/**
 * ADR 0446 — boot wiring of the five kernel services published plugins
 * resolve, each minted per calling plugin (`perCallerService`) and bound to
 * what the caller owns. Kept out of `index.ts`; the rules live in the facade
 * modules named below.
 *
 * | Service | Facade | Kind gate |
 * |---|---|---|
 * | `tigrisStore` | `tigrisStoreFacade.ts` (key space) | none |
 * | `conductorAwaitResolver@2` | `conductor/awaitResolverV2.ts` | channel |
 * | `channelDirectoryRegistry` | `channels/channelDirectoryFacade.ts` | channel |
 * | `uiRouteCatalog` | `kernelCatalogFacades.ts` (`list`) | none |
 * | `canvasOutputRegistry` | `kernelCatalogFacades.ts` (`has`) | none |
 *
 * The kernel's own reads (`KERNEL_SERVICE_CALLER`) keep the kernel object.
 */

import { CHANNEL_DIRECTORY_REGISTRY_SERVICE_NAME } from '@idaria/channel-sdk';
import {
  CANVAS_OUTPUT_REGISTRY_SERVICE_NAME,
  CONDUCTOR_AWAIT_RESOLVER_V2_SERVICE_NAME,
  perCallerService,
  TIGRIS_STORE_SERVICE_NAME,
  UI_ROUTE_CATALOG_SERVICE_NAME,
  type CanvasOutputLookup,
  type TigrisStore,
  type UiRouteDescriptor,
} from '@idaria/plugin-api';

import { channelDirectoryRegistryFacade, type HoldsChannelType } from '../channels/channelDirectoryFacade.js';
import type { ChannelDirectoryRegistry } from '../channels/channelDirectoryRegistry.js';
import { conductorAwaitResolverV2For, type AwaitResolverV2Deps } from '../conductor/awaitResolverV2.js';
import { canvasOutputLookup, kernelOrFacade, uiRouteCatalogReader } from './kernelCatalogFacades.js';
import { assertKindGate, type PluginKindFacts } from './pluginKindGate.js';
import { KERNEL_SERVICE_CALLER, type ServiceRegistry } from './serviceRegistry.js';
import { tigrisStoreFor, type TigrisKeySpaceRules } from './tigrisStoreFacade.js';

type Log = (message: string) => void;

const KERNEL = KERNEL_SERVICE_CALLER.pluginId;

/** `canvasOutputRegistry@1`: a plugin reads `has`. */
export function provideCanvasOutputRegistry(services: ServiceRegistry, registry: CanvasOutputLookup): void {
  const facade = canvasOutputLookup(registry);
  services.provide(
    CANVAS_OUTPUT_REGISTRY_SERVICE_NAME,
    perCallerService((caller) => kernelOrFacade(caller, KERNEL, registry, () => facade)),
  );
}

/** `uiRouteCatalog@1`: a plugin reads `list`, as copies. */
export function provideUiRouteCatalog(
  services: ServiceRegistry,
  catalog: { list(): readonly UiRouteDescriptor[] },
): void {
  const facade = uiRouteCatalogReader(catalog);
  services.provide(
    UI_ROUTE_CATALOG_SERVICE_NAME,
    perCallerService((caller) => kernelOrFacade(caller, KERNEL, catalog, () => facade)),
  );
}

/** `channelDirectoryRegistry@1`: channel plugins only, for the channel types they hold. */
export function provideChannelDirectoryRegistry(
  services: ServiceRegistry,
  registry: ChannelDirectoryRegistry,
  rules: { readonly kindFacts: PluginKindFacts; readonly holdsChannelType: HoldsChannelType },
  log: Log,
): void {
  services.provide(
    CHANNEL_DIRECTORY_REGISTRY_SERVICE_NAME,
    perCallerService((caller) => {
      if (caller.pluginId === KERNEL) return registry;
      assertKindGate(rules.kindFacts, caller, KERNEL, CHANNEL_DIRECTORY_REGISTRY_SERVICE_NAME, 'channel', log);
      return channelDirectoryRegistryFacade(registry, caller.pluginId, rules.holdsChannelType, log);
    }),
  );
}

/** `tigrisStore@1`: every plugin in its own key space. */
export function provideTigrisStore(
  services: ServiceRegistry,
  store: TigrisStore,
  rules: TigrisKeySpaceRules,
  log: Log,
): void {
  services.provide(
    TIGRIS_STORE_SERVICE_NAME,
    perCallerService((caller) => tigrisStoreFor(store, caller, KERNEL, rules, log)),
  );
}

/**
 * `conductorAwaitResolver@2`: channel plugins only. The first major is not
 * registered (retired with this release); a read of it answers `undefined`.
 */
export function provideConductorAwaitResolverV2(
  services: ServiceRegistry,
  kindFacts: PluginKindFacts,
  deps: AwaitResolverV2Deps,
  log: Log,
): void {
  services.provide(
    CONDUCTOR_AWAIT_RESOLVER_V2_SERVICE_NAME,
    perCallerService((caller) => {
      assertKindGate(kindFacts, caller, KERNEL, CONDUCTOR_AWAIT_RESOLVER_V2_SERVICE_NAME, 'channel', log);
      return conductorAwaitResolverV2For(caller, deps, log);
    }),
  );
}
