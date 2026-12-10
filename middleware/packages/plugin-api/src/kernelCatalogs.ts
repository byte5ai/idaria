/**
 * ADR 0446 rule 3 — read-only contracts over what every plugin contributed.
 *
 * A plugin contributes a UI route through `ctx.uiRoutes` and a canvas tool
 * through its manifest (`canvas_output: true` on a capability); both bind the
 * plugin id. Where a plugin has a use for the whole, it reads it here: read
 * members only, answers are copies.
 */

import type { UiRouteDescriptor } from './pluginContext.js';

/** The service key of the UI route catalogue (`uiRouteCatalog@1`). */
export const UI_ROUTE_CATALOG_SERVICE_NAME = 'uiRouteCatalog';

/** `uiRouteCatalog@1`: every UI route the active plugins registered. */
export interface UiRouteCatalogReader {
  /** Sorted by `order` (default 100), then plugin id, then route id. Copies. */
  list(): readonly UiRouteDescriptor[];
}

/** The service key of the canvas output lookup (`canvasOutputRegistry@1`). */
export const CANVAS_OUTPUT_REGISTRY_SERVICE_NAME = 'canvasOutputRegistry';

/** `canvasOutputRegistry@1`: whether an active plugin's manifest declares canvas output for a tool. */
export interface CanvasOutputLookup {
  has(toolName: string): boolean;
}
