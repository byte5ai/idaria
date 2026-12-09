/**
 * ADR 0446 rule 3 — the read-only contracts over what every plugin
 * contributed: `uiRouteCatalog@1` (`list`) and `canvasOutputRegistry@1`
 * (`has`). A plugin registers its routes through `ctx.uiRoutes` and declares
 * canvas tools in its manifest; neither write is reachable here. The kernel's
 * own reads keep the registries.
 */

import type { CanvasOutputLookup, ServiceCaller, UiRouteCatalogReader, UiRouteDescriptor } from '@idaria/plugin-api';

/** A frozen copy of one descriptor: the receiver shares nothing with the catalogue. */
function copyDescriptor(descriptor: UiRouteDescriptor): UiRouteDescriptor {
  return Object.freeze(structuredClone(descriptor));
}

/** `uiRouteCatalog@1` as a plugin gets it: `list()`, answering copies. */
export function uiRouteCatalogReader(catalog: { list(): readonly UiRouteDescriptor[] }): UiRouteCatalogReader {
  return Object.freeze({
    list: (): readonly UiRouteDescriptor[] => Object.freeze(catalog.list().map(copyDescriptor)),
  });
}

/** `canvasOutputRegistry@1` as a plugin gets it: `has` only. */
export function canvasOutputLookup(registry: CanvasOutputLookup): CanvasOutputLookup {
  return Object.freeze({
    has: (toolName: string): boolean => typeof toolName === 'string' && registry.has(toolName),
  });
}

/** Per caller: the kernel keeps `kernelObject`, a plugin gets `facade`. */
export function kernelOrFacade<K, F>(caller: ServiceCaller, kernelCallerId: string, kernelObject: K, facade: () => F): K | F {
  return caller.pluginId === kernelCallerId ? kernelObject : facade();
}
