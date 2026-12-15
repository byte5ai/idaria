/**
 * Field classification — the ONE writer of the privacy shield's
 * `non_personal_fields`: a read-modify-write through the installed-registry
 * update the `PATCH /admin/runtime/installed/:id/config` route uses,
 * serialized per plugin id. The admin routes (decision, legacy conversion,
 * bulk accept / undo) and the recompute's auto-approval share one instance,
 * so their writes never interleave. A bulk accept holds the lock from its
 * coverage check through its commit to its write (`locked`), a conversion and
 * an undo from their write through their commit (`editThen`).
 *
 * Known race (L3, accepted): the lock only orders writes made through this
 * editor. A concurrent `PATCH /admin/runtime/installed/:id/config` (the
 * generic plugin settings form) is not serialized against it, so one of the
 * two writes can overwrite the other's `non_personal_fields`. Both outcomes
 * fail safe — a lost append leaves the field masked, a lost removal is
 * visible on the page as still confirmed — so it is left as is.
 */

import type { InstalledRegistry } from '../../plugins/installedRegistry.js';
import type { PluginCatalog } from '../../plugins/manifestLoader.js';
import { createKeyedMutex } from '../../platform/keyedMutex.js';
import { autoApproveSettingsOf, type AutoApproveSettings } from './autoApprove.js';
import { NON_PERSONAL_FIELDS_KEY, privacyShieldInstalledId } from './shieldConfig.js';

/** A refused edit; `body` is the 409 response the routes send. */
export class ConfigEditConflict extends Error {
  constructor(readonly body: Record<string, unknown>) {
    super(String(body['error']));
    this.name = 'ConfigEditConflict';
  }
}

export interface ConfigChange {
  readonly before: string;
  readonly after: string;
  readonly shieldId: string;
}

/** The setting as the holder of the plugin lock sees it. */
export interface LockedSetting {
  /** The value when the lock was taken. */
  readonly value: string;
  readonly shieldId: string;
  /** Store `edit` of the value as it is at that moment; the lock stays held. */
  edit(edit: (before: string) => string | Promise<string>): Promise<ConfigChange>;
}

export interface NonPersonalFieldsEditor {
  /** Run `edit` on the current value under the plugin lock and store the
   *  result when it differs. `edit` may throw to refuse (nothing is written);
   *  it may be async — e.g. to re-read a decision inside the lock.
   *  Throws `ConfigEditConflict({ error: 'privacy_shield_not_installed' })`
   *  without a shield. */
  edit(edit: (before: string) => string | Promise<string>): Promise<ConfigChange>;
  /** `edit`, then `step` under the same plugin lock: no other write of this
   *  editor lands between the setting change and the end of `step`. When
   *  `step` throws, the value goes back to what it was before the edit (a
   *  failed put-back is logged) and the error is rethrown. */
  editThen<T>(
    edit: (before: string) => string | Promise<string>,
    step: (change: ConfigChange) => Promise<T>,
  ): Promise<{ change: ConfigChange; result: T }>;
  /** Run `work` under the plugin lock without changing the setting first: for
   *  a caller that commits its database step before the setting follows from
   *  it, so a kernel that stops in between leaves no entry without its rows.
   *  No other write of this editor lands before `work` ends. */
  locked<T>(work: (setting: LockedSetting) => Promise<T>): Promise<T>;
  /** The shield's auto-approval settings, read now. */
  autoApproveSettings(): AutoApproveSettings;
}

export function createNonPersonalFieldsEditor(deps: {
  readonly installedRegistry: Pick<InstalledRegistry, 'list' | 'get' | 'updateConfig'>;
  readonly catalog?: Pick<PluginCatalog, 'get'>;
}): NonPersonalFieldsEditor {
  const withPluginLock = createKeyedMutex();
  const notInstalled = (): ConfigEditConflict =>
    new ConfigEditConflict({ error: 'privacy_shield_not_installed' });
  const valueOf = (config: Record<string, unknown>): string => {
    const current = config[NON_PERSONAL_FIELDS_KEY];
    return typeof current === 'string' ? current : '';
  };
  const store = async (shieldId: string, config: Record<string, unknown>, value: string): Promise<void> => {
    const nextConfig: Record<string, unknown> = { ...config };
    if (value.length === 0) delete nextConfig[NON_PERSONAL_FIELDS_KEY];
    else nextConfig[NON_PERSONAL_FIELDS_KEY] = value;
    await deps.installedRegistry.updateConfig(shieldId, nextConfig);
  };
  /** Caller holds the plugin lock. */
  const apply = async (
    shieldId: string,
    edit: (before: string) => string | Promise<string>,
  ): Promise<ConfigChange> => {
    const entry = deps.installedRegistry.get(shieldId);
    if (entry === undefined) throw notInstalled();
    const before = valueOf(entry.config);
    const after = await edit(before);
    if (after !== before) await store(shieldId, entry.config, after);
    return { before, after, shieldId };
  };
  const shield = (): string => {
    const shieldId = privacyShieldInstalledId(deps.installedRegistry, deps.catalog);
    if (shieldId === undefined) throw notInstalled();
    return shieldId;
  };
  return {
    async edit(edit) {
      const shieldId = shield();
      return withPluginLock(shieldId, () => apply(shieldId, edit));
    },
    async editThen(edit, step) {
      const shieldId = shield();
      return withPluginLock(shieldId, async () => {
        const change = await apply(shieldId, edit);
        try {
          return { change, result: await step(change) };
        } catch (err) {
          if (change.after !== change.before) {
            // The settings form writes this key without the lock: a value
            // it stored meanwhile is not overwritten.
            const entry = deps.installedRegistry.get(shieldId);
            if (entry !== undefined && valueOf(entry.config) === change.after) {
              await store(shieldId, entry.config, change.before).catch((undoErr: unknown) => {
                console.error(
                  '[privacy-fields] putting the setting back after a failed step failed:',
                  undoErr instanceof Error ? undoErr.message : String(undoErr),
                );
              });
            }
          }
          throw err;
        }
      });
    },
    async locked(work) {
      const shieldId = shield();
      return withPluginLock(shieldId, async () => {
        const entry = deps.installedRegistry.get(shieldId);
        if (entry === undefined) throw notInstalled();
        return work({ value: valueOf(entry.config), shieldId, edit: (edit) => apply(shieldId, edit) });
      });
    },
    autoApproveSettings() {
      const shieldId = privacyShieldInstalledId(deps.installedRegistry, deps.catalog);
      const config = shieldId !== undefined ? deps.installedRegistry.get(shieldId)?.config : undefined;
      return autoApproveSettingsOf(config);
    },
  };
}
