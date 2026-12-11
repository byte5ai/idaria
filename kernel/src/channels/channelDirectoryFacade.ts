/**
 * ADR 0446 — `channelDirectoryRegistry@1` bound to the calling channel plugin.
 *
 * A channel plugin contributes the directory of a channel type it holds (the
 * notion of ADR-0302: what it claimed, else what its manifest derives; a type
 * nobody holds yet is claimed by the call). The kernel stamps the caller's
 * kernel-known id as `originPluginId`. `unregister` removes only the caller's
 * own entry. The aggregate (`listAll`, `types`, `size`) is the kernel's: the
 * administrator routes read it, no plugin does.
 */

import {
  CHANNEL_DIRECTORY_REGISTRY_SERVICE_NAME,
  type ChannelDirectoryRegistry as ChannelDirectoryRegistryContract,
  type ChannelKeyDirectory,
  type ChannelKeyEntry,
} from '@idaria/channel-sdk';
import { PluginServiceRefusedError } from '@idaria/plugin-api';

import type { ChannelDirectoryRegistry } from './channelDirectoryRegistry.js';
import { PUBLIC_API_CHANNEL_ID } from './turnOriginGuard.js';

/** Channel types only the kernel serves: the web account room, the browser chat, Conductor timers. */
export const KERNEL_CHANNEL_TYPES: ReadonlySet<string> = new Set(['http', 'web', 'timer']);

/** Whether `pluginId` holds `channelType`, claiming it when nobody does. */
export type HoldsChannelType = (pluginId: string, channelType: string) => boolean;

type Log = (message: string) => void;

/** A plugin-chosen value for a log line: one line, at most 64 characters. */
function logSafe(value: unknown): string {
  return String(value).replace(/[^\x20-\x7e]/g, '?').slice(0, 64);
}

/** The registry a plugin (`pluginId`) gets. */
export function channelDirectoryRegistryFacade(
  registry: ChannelDirectoryRegistry,
  pluginId: string,
  holdsChannelType: HoldsChannelType,
  log: Log,
): ChannelDirectoryRegistryContract {
  /** `channelType` is trimmed and lower-cased. */
  const holds = (channelType: string): boolean => {
    if (channelType === '' || KERNEL_CHANNEL_TYPES.has(channelType)) return false;
    if (channelType === 'api' && pluginId !== PUBLIC_API_CHANNEL_ID) return false;
    return holdsChannelType(pluginId, channelType);
  };
  return Object.freeze({
    register(directory: ChannelKeyDirectory): void {
      // read once: the check and the entry see the same type and lister
      const channelType = typeof directory?.channelType === 'string' ? directory.channelType.trim().toLowerCase() : '';
      const listKeys = directory?.listKeys;
      // the lister first: a refused call claims no channel type
      if (typeof listKeys !== 'function' || !holds(channelType)) {
        log(
          `[security-audit] channelDirectoryRegistry: plugin ${pluginId} registered a directory for channel type '${logSafe(channelType)}' it does not hold, or without a lister — refused`,
        );
        throw new PluginServiceRefusedError(CHANNEL_DIRECTORY_REGISTRY_SERVICE_NAME, 'register', pluginId);
      }
      registry.register({
        channelType,
        originPluginId: pluginId,
        listKeys: (): Promise<readonly ChannelKeyEntry[]> => listKeys.call(directory),
      });
    },
    unregister(channelType: string): void {
      if (typeof channelType !== 'string') return;
      registry.unregisterOwned(channelType.trim().toLowerCase(), pluginId);
    },
  });
}
