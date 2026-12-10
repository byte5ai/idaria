import { formatSessionScope, parseSessionScope } from '@idaria/channel-sdk';

import { turnContext } from '../turnContext.js';
import { currentPluginSandboxScope, isReservedPluginSandboxScope } from './pluginSandboxScope.js';

/**
 * The scope key `execute`, `publish` and `publish_rollback` work under: the
 * sandbox a call runs in, and for publish the owner of an app (the scope that
 * published its version 1, `publishAccess.ts`). One resolver for all three, so
 * the sandbox a call uses and the owner it is checked as never differ.
 *
 * In order:
 *  1. A scope the kernel stated (ADR-0407, a plugin's own sandbox
 *     `plugin:<id>`) wins over whatever turn the call happens to run in.
 *  2. A call outside any turn, with no stated scope, has no scope (#2521).
 *     It used to fall back to one literal key every turn-less caller shared,
 *     so they all landed in one container and counted as one owner.
 *  3. A scoped turn uses its session scope, unless that scope falls into the
 *     namespace reserved for plugin sandboxes.
 *  4. An unscoped turn gets a key of its own turn id (the #445 lesson: two
 *     unrelated unscoped turns must not share a bucket). A turn without an id
 *     has none, for the same reason as 2.
 */
export type SandboxScopeResolution =
  | { readonly ok: true; readonly scopeKey: string }
  | { readonly ok: false; readonly reason: SandboxScopeRefusal };

export type SandboxScopeRefusal = 'reserved_scope' | 'no_turn';

export function resolveSandboxScopeKey(): SandboxScopeResolution {
  const stated = currentPluginSandboxScope();
  if (stated !== undefined) return { ok: true, scopeKey: stated };
  const turn = turnContext.current();
  if (turn === undefined) return { ok: false, reason: 'no_turn' };
  const scope = parseSessionScope(turn.sessionScope);
  if (scope.kind !== 'unscoped') {
    const key = formatSessionScope(scope);
    return isReservedPluginSandboxScope(key) ? { ok: false, reason: 'reserved_scope' } : { ok: true, scopeKey: key };
  }
  const turnId = turn.turnId;
  if (typeof turnId !== 'string' || turnId.length === 0) return { ok: false, reason: 'no_turn' };
  return { ok: true, scopeKey: `unscoped:${turnId}` };
}

/** Why a call got no scope, as the end of a tool's refusal text. */
export function sandboxScopeRefusalText(reason: SandboxScopeRefusal): string {
  return reason === 'reserved_scope'
    ? 'this conversation has no sandbox of its own (its scope is reserved)'
    : 'this call runs outside a conversation and the kernel stated no sandbox for it';
}
