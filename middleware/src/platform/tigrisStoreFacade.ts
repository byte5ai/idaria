/**
 * ADR 0446 — `tigrisStore@1` bound to the calling plugin's key space.
 *
 * The kernel publishes one object store (ADR-0115). A plugin gets a facade with
 * the members of `TigrisStore` that serves a key only inside the caller's key
 * space: a prefix the kernel names, never one the plugin states. Outside it,
 * `exists` answers `false`, `getStream` fails as for a missing object
 * (`isNotFound`), `put` and `delete` are refused (`PluginServiceRefusedError`)
 * with a `[security-audit]` line naming the plugin.
 *
 * Key spaces:
 *  - every plugin: `plugins/<encoded plugin id>/`;
 *  - `@idaria/channel-teams`: its attachment prefix and `/` (the setup field
 *    `teams_attachment_key_prefix`, else `TEAMS_ATTACHMENT_KEY_PREFIX`), read
 *    per call from the instance's configuration. A prefix that equals or
 *    overlaps a root the kernel writes under is not a key space.
 *
 * The kernel's own reads and the bundled agent runtime (which reads the bound
 * attachments of a conversation for the kernel, ADR-0178) keep the store.
 *
 * A contract boundary, not isolation (ADR-0411).
 */

import { PluginServiceRefusedError, TIGRIS_STORE_SERVICE_NAME, type ServiceCaller, type TigrisStore } from '@idaria/plugin-api';

/** The root under which the kernel names every plugin's default key space. */
export const PLUGIN_KEY_SPACE_ROOT = 'plugins/';

/**
 * Roots the kernel and its bundled modules write under in the shared store:
 * the plugins' key spaces, web-chat uploads (ADR-0310), Office documents
 * (`documents/<tenant>/…`) and rendered diagrams under their tenant (default
 * tenant `default`). No recorded key space may equal or overlap one of them.
 */
export const KERNEL_KEY_ROOTS: readonly string[] = Object.freeze([
  PLUGIN_KEY_SPACE_ROOT,
  'web-chat/',
  'documents/',
  'default/',
]);

/** Whether `value` holds a character a stored key never needs: a backslash or a control character. */
function hasUnsafeKeyChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f || code === 0x5c) return true;
  }
  return false;
}

/**
 * Whether the part of a key after its key space names a plain object: no
 * empty, `.` or `..` segment and no backslash or control character, so no
 * backend that normalises paths can read it as a key outside the space.
 */
export function isPlainKeyRest(rest: string): boolean {
  if (rest === '' || hasUnsafeKeyChar(rest)) return false;
  return rest.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

/** The default key space of `pluginId`: one path segment, so no space is a prefix of another. */
export function pluginKeySpace(pluginId: string): string {
  return `${PLUGIN_KEY_SPACE_ROOT}${encodeURIComponent(pluginId)}/`;
}

/**
 * The key space a configured prefix names (`<prefix>/`), or `undefined` when
 * it names none: blank, a segment a backend could normalise, or equal to or
 * overlapping a kernel root.
 */
export function recordedKeySpace(prefix: string | undefined): string | undefined {
  if (typeof prefix !== 'string') return undefined;
  const trimmed = prefix.trim().replace(/\/+$/, '');
  // Its segments follow the rule of a key's rest: no empty, `.` or `..`
  // segment, no backslash or control character (a leading `/` is an empty one).
  if (!isPlainKeyRest(trimmed)) return undefined;
  const space = `${trimmed}/`;
  const overlaps = KERNEL_KEY_ROOTS.some((root) => space.startsWith(root) || root.startsWith(space));
  return overlaps ? undefined : space;
}

export interface TigrisKeySpaceRules {
  /** Whether the caller keeps the kernel's store (the bundled agent runtime). */
  readonly keepsStore: (pluginId: string) => boolean;
  /**
   * The configured prefix a record names for this plugin, read per call
   * (`@idaria/channel-teams`: its attachment prefix), or `null` when no record
   * names the plugin (its default key space applies).
   */
  readonly recordedPrefix: (pluginId: string) => string | undefined | null;
}

type Log = (message: string) => void;

/** A missing object as the S3 store reports it, so `isNotFound` reads it. */
function notFound(): Error {
  const err = new Error('object not found') as Error & { name: string; $metadata: { httpStatusCode: number } };
  err.name = 'NotFound';
  err.$metadata = { httpStatusCode: 404 };
  return err;
}

/** A plugin-chosen value for a log line: one line, at most 64 characters. */
function logSafe(value: unknown): string {
  return String(value).replace(/[^\x20-\x7e]/g, '?').slice(0, 64);
}

/** The facade a plugin (`pluginId`) gets over `store`. */
export function tigrisStoreFacade(store: TigrisStore, pluginId: string, rules: TigrisKeySpaceRules, log: Log): TigrisStore {
  const space = (): string | undefined => {
    const recorded = rules.recordedPrefix(pluginId);
    return recorded === null ? pluginKeySpace(pluginId) : recordedKeySpace(recorded);
  };
  /** The key, when it lies in the caller's space; else `undefined`. */
  const own = (key: unknown): string | undefined => {
    if (typeof key !== 'string') return undefined;
    const prefix = space();
    if (prefix === undefined || !key.startsWith(prefix)) return undefined;
    return isPlainKeyRest(key.slice(prefix.length)) ? key : undefined;
  };
  const refuse = (member: string, key: unknown): PluginServiceRefusedError => {
    log(
      `[security-audit] tigrisStore: plugin ${pluginId} called ${member} on key '${logSafe(key)}' outside its key space — refused`,
    );
    return new PluginServiceRefusedError(TIGRIS_STORE_SERVICE_NAME, member, pluginId);
  };
  const remove = store.delete;
  const facade: TigrisStore = {
    get keyPrefix() {
      return space();
    },
    exists: async (key) => {
      const k = own(key);
      return k === undefined ? false : store.exists(k);
    },
    put: async (key, body, contentType) => {
      const k = own(key);
      if (k === undefined) throw refuse('put', key);
      await store.put(k, body, contentType);
    },
    getStream: async (key) => {
      const k = own(key);
      if (k === undefined) throw notFound();
      return store.getStream(k);
    },
    ...(typeof remove === 'function'
      ? {
          delete: async (key: string) => {
            const k = own(key);
            if (k === undefined) throw refuse('delete', key);
            await remove.call(store, k);
          },
        }
      : {}),
  };
  return Object.freeze(facade);
}

/** `tigrisStore@1` for one caller: the kernel and the bundled agent runtime keep the store. */
export function tigrisStoreFor(
  store: TigrisStore,
  caller: ServiceCaller,
  kernelCallerId: string,
  rules: TigrisKeySpaceRules,
  log: Log,
): TigrisStore {
  if (caller.pluginId === kernelCallerId || rules.keepsStore(caller.pluginId)) return store;
  return tigrisStoreFacade(store, caller.pluginId, rules, log);
}
