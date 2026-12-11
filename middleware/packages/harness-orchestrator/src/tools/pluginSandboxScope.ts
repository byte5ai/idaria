/**
 * ADR-0407 — the sandbox a plugin's administrator-granted `execute` runs in.
 *
 * Without a turn the sandbox tool would fall back to one container every
 * turn-less caller shares, and inside some agent's turn it would use that
 * conversation's sandbox. When the kernel allows a call through a plugin's
 * administrator grant it states the scope itself, `plugin:<plugin id>`, and the
 * sandbox tool takes it before anything the turn says. The prefix is
 * reserved: a scope derived from a turn that happens to start with it is
 * refused, so no conversation can reach a plugin's sandbox.
 *
 * Kernel-private: no plugin service publishes it (ADR-0393 "Code that goes
 * around the plugin API").
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { consumerHandles } from '../bootHandles.js';

export const PLUGIN_SANDBOX_SCOPE_PREFIX = 'plugin:';

const statedScope = new AsyncLocalStorage<string>();

/** Runs `fn` with the sandbox of `pluginId` as the scope `execute` uses. */
export type PluginSandboxRunner = <T>(pluginId: string, fn: () => Promise<T>) => Promise<T>;

/**
 * #2716 / ADR 0442 — the opener of a plugin's sandbox scope. Slots: the
 * kernel's plugin context (`pluginContext`) takes it when its module loads;
 * `kernel` is the kernel's boot slot. Not in the package index.
 */
export const installPluginSandbox = consumerHandles<
  'kernel' | 'pluginContext',
  PluginSandboxRunner,
  'pluginContext'
>(
  'plugin sandbox scope',
  ['kernel', 'pluginContext'],
  (pluginId, fn) => {
    if (pluginId.trim().length === 0) {
      return Promise.reject(new Error('runInPluginSandbox: a plugin id is required'));
    }
    return statedScope.run(`${PLUGIN_SANDBOX_SCOPE_PREFIX}${pluginId}`, fn);
  },
  { pluginContext: 'plugin context' },
);

/** The sandbox scope the kernel stated for the current call, if any. */
export function currentPluginSandboxScope(): string | undefined {
  return statedScope.getStore();
}

/** True for a scope key in the namespace reserved for plugin sandboxes. */
export function isReservedPluginSandboxScope(scopeKey: string): boolean {
  return scopeKey.startsWith(PLUGIN_SANDBOX_SCOPE_PREFIX);
}
