/**
 * ADR-0423 — the kernel's two lines around a `conductor_only` tool.
 *
 * 1. Each dispatcher refuses by the flag, before grants and before the
 *    handler. The registry already hides a flagged tool from every ordinary
 *    lookup (`NativeToolRegistry.get`, `has`, `list…`), so a dispatcher that
 *    asks it finds no such tool; the routes that answer with a specific
 *    refusal (`ctx.tools.invoke`) ask `isConductorOnly` and log here.
 * 2. The handler the registry stores is {@link conductorOnlyHandler}: it calls
 *    the plugin's handler only inside the action scope of the step whose
 *    action is this tool, of the plugin that declared it. Anything else is a
 *    dispatcher that forgot line 1, logged as an error every time.
 */

import { CONDUCTOR_ONLY_REFUSAL_CODE, type NativeToolHandler } from '@idaria/plugin-api';

import { currentConductorAction } from './conductorActionScope.js';

/** Where a refusal happened (the log's `route`). */
export type ConductorOnlyRoute =
  | 'model_loop'
  | 'helper'
  | 'tools_invoke'
  | 'fast_lane'
  | 'trigger_data_action'
  | 'canvas_action'
  | 'tool_server'
  | 'builder_preview'
  | 'handler_gate'
  | 'other';

/** The handler gate refused: a dispatcher reached a `conductor_only` tool outside its step. */
export class ConductorOnlyError extends Error {
  readonly code = CONDUCTOR_ONLY_REFUSAL_CODE;
  constructor(readonly toolName: string) {
    super(`tool '${toolName}' runs only as a workflow action step (conductor_only)`);
    this.name = 'ConductorOnlyError';
  }
}

/** Lines of the same tool, route and caller are counted, not repeated, within this window. */
export const CONDUCTOR_ONLY_LOG_FOLD_MS = 60 * 60_000;

interface Folded {
  at: number;
  count: number;
}

const folded = new Map<string, Folded>();

export interface ConductorOnlyRefusal {
  readonly tool: string;
  readonly owner: string | undefined;
  readonly route: ConductorOnlyRoute;
  /** The calling plugin or the turn's agent; never the input. */
  readonly caller?: string;
}

export interface ConductorOnlyLogSink {
  warn(line: string): void;
  error(line: string): void;
}

const consoleSink: ConductorOnlyLogSink = {
  warn: (line) => console.warn(line),
  error: (line) => console.error(line),
};

/**
 * One kernel log line per refusal. `handler_gate` lines are never folded:
 * each is a kernel defect. Others are folded per tool, route and caller
 * within {@link CONDUCTOR_ONLY_LOG_FOLD_MS}.
 */
export function logConductorOnlyRefusal(
  refusal: ConductorOnlyRefusal,
  sink: ConductorOnlyLogSink = consoleSink,
  now: number = Date.now(),
): void {
  const base = `[security-audit] conductor-only: tool '${refusal.tool}' (plugin ${refusal.owner ?? 'unknown'}) refused on route ${refusal.route}${
    refusal.caller !== undefined ? ` for ${refusal.caller}` : ''
  }`;
  if (refusal.route === 'handler_gate') {
    sink.error(`${base} — a dispatcher reached the handler without its own check (kernel defect)`);
    return;
  }
  const key = `${refusal.tool}\u0000${refusal.route}\u0000${refusal.caller ?? ''}`;
  const seen = folded.get(key);
  if (seen !== undefined && now - seen.at < CONDUCTOR_ONLY_LOG_FOLD_MS) {
    seen.count++;
    return;
  }
  const more = seen !== undefined && seen.count > 0 ? ` (+${String(seen.count)} in the last hour)` : '';
  folded.set(key, { at: now, count: 0 });
  sink.warn(`${base}${more}`);
}

/** Tests only: forget folded lines. */
export function resetConductorOnlyLogFold(): void {
  folded.clear();
}

/**
 * The handler the registry stores for a `conductor_only` tool: runs `handler`
 * only inside the action step of `toolName` of the plugin `ownerId`.
 */
export function conductorOnlyHandler(toolName: string, ownerId: string | undefined, handler: NativeToolHandler): NativeToolHandler {
  return (input, context) => {
    const action = currentConductorAction();
    if (
      action !== undefined &&
      ownerId !== undefined &&
      action.actionId === toolName &&
      action.declaringPluginId === ownerId
    ) {
      return handler(input, context);
    }
    logConductorOnlyRefusal({ tool: toolName, owner: ownerId, route: 'handler_gate' });
    return Promise.reject(new ConductorOnlyError(toolName));
  };
}
