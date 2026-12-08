/**
 * ADR 0424 §8 — the ONE place a scoped tool's handler is called from.
 *
 * `NativeToolRegistry` never stores the handler of a tool registered with an
 * access scope as given: it stores {@link scopedToolHandler}'s wrapper, which
 * asks {@link checkToolAccessScope} first. Every path that reaches a handler
 * through the registry (the model's tool loop, the subscription-CLI loopback
 * server, the public tool server, `ctx.tools.invoke`, workflow action steps,
 * trigger data actions) therefore runs the check, and a path added later
 * cannot be without it.
 *
 * Whom the call is for comes from the kernel's own record (`callAudience.ts`):
 * the running agent turn's record, else the run a kernel entry point stated,
 * else a public-tool-server call with an API key. The decision itself — who
 * holds a scope — is the kernel's (`src/accessScopes`), installed here as the
 * {@link ToolAccessAuthority}. Without an authority nothing is held.
 */

import type { AccessScopeHolding, AccessScopeRefusalReason, NativeToolHandler } from '@idaria/plugin-api';

import { processWideStore } from './facilitatorAgent.js';
import type { CallAudience, ReaderIdentity, RunOriginator, UnattendedRunKind } from './callAudience.js';
import { currentAgentTurnAccess, turnContext } from './turnContext.js';
import { currentDispatchCaller } from './toolCallerContext.js';
import { accessScopeLabelCapability, unionLabels, type LabelSet } from './discretion/labels.js';
import type { AccessScopeAllowance } from './discretion/flowRule.js';

export type ScopeDecision =
  | { readonly outcome: 'held'; readonly via?: AccessScopeHolding }
  | { readonly outcome: 'refused'; readonly reason: AccessScopeRefusalReason };

export interface UnattendedUse {
  readonly pluginId: string;
  readonly scopeId: string;
  readonly toolName?: string;
  readonly agentSlug?: string;
  readonly run: UnattendedRunKind;
  readonly ref?: string;
  readonly originator: RunOriginator;
  readonly via: AccessScopeHolding;
}

/** The kernel's answers, installed once it is wired. */
export interface ToolAccessAuthority {
  /** Every reader holds the scope (bindings, groups, administrators). A use
   *  that rests on administrator status is recorded by the kernel. */
  forReaders(pluginId: string, scopeId: string, readers: readonly ReaderIdentity[]): Promise<ScopeDecision>;
  /** The originator holds the scope now; `no_originator` when it cannot be
   *  resolved. */
  forOriginator(pluginId: string, scopeId: string, originator: RunOriginator | undefined): Promise<ScopeDecision>;
  /** `access_scope.unattended_use`, written before the handler runs. THROWS
   *  when it cannot be written: the call is then refused. */
  recordUnattendedUse(use: UnattendedUse): Promise<void>;
  /**
   * ADR 0424 §10 — whether a scope LABEL may reach these people: as
   * {@link forReaders}, except that a scope the plugin no longer declares
   * (or a removed plugin's) reaches administrators only.
   */
  labelReachesReaders(pluginId: string, scopeId: string, readers: readonly ReaderIdentity[]): Promise<boolean>;
  /** The same for the originator of an unattended run (an agent it consults). */
  labelReachesOriginator(pluginId: string, scopeId: string, originator: RunOriginator | undefined): Promise<boolean>;
}

const AUTHORITY_KEY = Symbol.for('idaria.accessScopes.toolAuthority');
type AuthorityHolder = Record<symbol, ToolAccessAuthority | undefined>;

/** Kernel-only: install (or, with `undefined`, remove) the authority. */
export function setToolAccessAuthority(authority: ToolAccessAuthority | undefined): void {
  (globalThis as unknown as AuthorityHolder)[AUTHORITY_KEY] = authority;
}

function installedAuthority(): ToolAccessAuthority | undefined {
  return (globalThis as unknown as AuthorityHolder)[AUTHORITY_KEY];
}

/** Runs a kernel entry point stated around work that opens no agent turn. */
const runAudiences = processWideStore<CallAudience>('idaria.accessScopes.runAudience');

/**
 * Kernel entry points only (routine runner, trigger executor, Conductor,
 * public API channel): run `fn` as work for `audience`. An agent turn opened
 * inside takes it over as its own record.
 */
export function runWithCallAudience<T>(audience: CallAudience, fn: () => T): T {
  return runAudiences.run(audience, fn);
}

/** The audience a run entry point stated around the current call, if any. */
export function statedRunAudience(): CallAudience | undefined {
  return runAudiences.getStore();
}

/** Whom the current call is for, by the kernel's records; `undefined`: nobody. */
export function currentCallAudience(): CallAudience | undefined {
  const turn = currentAgentTurnAccess();
  if (turn) return turn;
  const run = runAudiences.getStore();
  if (run) return run;
  const caller = currentDispatchCaller();
  if (caller?.principalKind === 'api_key' && caller.principal) {
    return { kind: 'unattended', run: 'api_key', ref: caller.principal, originator: { apiKeyId: caller.principal } };
  }
  return undefined;
}

/**
 * ADR 0424 §9 — who becomes the originator of a routine or trigger the
 * current call creates: the sender of the turn a person's message started,
 * or the originator of the unattended run that creates it. `undefined`:
 * nobody on record, so the new run will hold no scope.
 */
export function currentOriginatorCandidate(): RunOriginator | undefined {
  const audience = currentCallAudience();
  if (!audience) return undefined;
  return audience.kind === 'readers' ? audience.sender : audience.originator;
}

/** The originator as stored with a routine or trigger (JSON), or `undefined`. */
export function parseStoredOriginator(raw: unknown): RunOriginator | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const v = raw as Record<string, unknown>;
  const text = (value: unknown): string | undefined =>
    typeof value === 'string' && value.length > 0 && value.length <= 320 ? value : undefined;
  const apiKeyId = text(v['apiKeyId']);
  if (apiKeyId) return { apiKeyId };
  const out = {
    ...(text(v['principal']) ? { principal: text(v['principal'])! } : {}),
    ...(text(v['accountUserId']) ? { accountUserId: text(v['accountUserId'])! } : {}),
    ...(text(v['entraObjectId']) ? { entraObjectId: text(v['entraObjectId'])! } : {}),
    ...(text(v['entraTenantId']) ? { entraTenantId: text(v['entraTenantId'])! } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

export type ToolScopeCheck =
  | { readonly outcome: 'held'; readonly by: 'readers' }
  | { readonly outcome: 'held'; readonly by: 'originator'; readonly run: UnattendedRunKind }
  | { readonly outcome: 'refused'; readonly reason: AccessScopeRefusalReason };

/** ADR 0424 §10 — runs whose output carries a scope (a scoped tool ran in
 *  them, or their answer went out with a scope label). */
const scopedRuns = new WeakSet<CallAudience>();

/**
 * Whether work done for `audience` brought scoped data into what it
 * delivers. A routine run that did is not reused as conversation context
 * (ADR-0279): the delivery would be read again without its label.
 */
export function carriedScopedData(audience: CallAudience): boolean {
  return scopedRuns.has(audience);
}

/** One `unattended_use` row per run and scope: which audiences wrote for which scope. */
const recordedUses = new WeakMap<CallAudience, Set<string>>();

/**
 * Whether the call running here may use `scopeId` of `pluginId`. Writes the
 * `unattended_use` row of an unattended run before answering `held`.
 */
export async function checkToolAccessScope(
  pluginId: string,
  scopeId: string,
  toolName: string | undefined,
): Promise<ToolScopeCheck> {
  const authority = installedAuthority();
  if (!authority) return { outcome: 'refused', reason: 'unavailable' };
  const audience = currentCallAudience();
  if (!audience) return { outcome: 'refused', reason: 'unattributed' };
  if (audience.kind === 'readers') {
    let readers: readonly ReaderIdentity[] | undefined;
    try {
      readers = await audience.readers();
    } catch {
      readers = undefined;
    }
    if (!readers || readers.length === 0) return { outcome: 'refused', reason: 'unavailable' };
    const decision = await authority.forReaders(pluginId, scopeId, readers);
    return decision.outcome === 'held' ? { outcome: 'held', by: 'readers' } : decision;
  }
  const decision = await authority.forOriginator(pluginId, scopeId, audience.originator);
  if (decision.outcome === 'refused') return decision;
  if (!audience.originator) return { outcome: 'refused', reason: 'no_originator' };
  const written = recordedUses.get(audience) ?? new Set<string>();
  const key = `${pluginId}\u0000${scopeId}`;
  if (!written.has(key)) {
    const ctx = turnContext.current();
    try {
      await authority.recordUnattendedUse({
        pluginId,
        scopeId,
        ...(toolName !== undefined ? { toolName } : {}),
        ...(ctx?.agentSlug ? { agentSlug: ctx.agentSlug } : {}),
        run: audience.run,
        ...(audience.ref !== undefined ? { ref: audience.ref } : {}),
        originator: audience.originator,
        via: decision.via ?? 'binding',
      });
    } catch {
      return { outcome: 'refused', reason: 'unavailable' };
    }
    written.add(key);
    recordedUses.set(audience, written);
  }
  return { outcome: 'held', by: 'originator', run: audience.run };
}

/** The tool result of a refusal: a fixed sentence naming no person, group or scope. */
export const ACCESS_SCOPE_TOOL_REFUSAL =
  'Error: this tool was not run. Its data is restricted, and not everyone this answer reaches may see it. ' +
  'This is a permission boundary, not a transient failure: retrying will not help. Continue without it.';

/**
 * The handler the registry stores for a tool registered with `accessScope`:
 * the check first, then the plugin's handler, and the scope as a discretion
 * label on the turn that read the result (ADR 0424 §10).
 */
export function scopedToolHandler(
  pluginId: string,
  scopeId: string,
  toolName: string,
  handler: NativeToolHandler,
): NativeToolHandler {
  return async (input, context) => {
    const check = await checkToolAccessScope(pluginId, scopeId, toolName);
    if (check.outcome === 'refused') {
      console.warn(`[access-scopes] tool refused: plugin=${pluginId} scope=${scopeId} tool=${toolName} reason=${check.reason}`);
      return ACCESS_SCOPE_TOOL_REFUSAL;
    }
    const result = await handler(input, context);
    const audience = currentCallAudience();
    if (audience) scopedRuns.add(audience);
    // ADR 0424 §10 — what the tool returned keeps its scope in the turn.
    const state = turnContext.current()?.discretion;
    if (state) state.labels = unionLabels(state.labels, [{ kind: 'access_scope', plugin: pluginId, scope: scopeId }]);
    return result;
  };
}

/**
 * ADR 0424 §10 — what the flow rule needs about the scope labels of `labels`
 * at an egress to people (`people`) or to another agent (`agent`) from the
 * current call:
 *
 *  - readers on record: the scopes every one of them holds (`accessScopes`);
 *  - an unattended run, towards people: its delivery goes to the destination
 *    its originator fixed (`originatorDestination`);
 *  - an unattended run, towards an agent: the scopes its originator holds;
 *  - nobody on record, or no authority: no scope (`accessScopes` empty).
 *
 * Empty object when `labels` holds no scope label: nothing to decide.
 */
export async function scopeEgressFor(
  labels: LabelSet,
  towards: 'people' | 'agent',
): Promise<{ readonly accessScopes?: AccessScopeAllowance; readonly originatorDestination?: true }> {
  const scoped = labels.labels.filter(
    (label): label is Extract<typeof label, { kind: 'access_scope' }> => label.kind === 'access_scope',
  );
  if (scoped.length === 0) return {};
  const none = { accessScopes: { held: new Set<string>() } };
  const authority = installedAuthority();
  const audience = currentCallAudience();
  if (!authority || !audience) return none;
  if (audience.kind === 'unattended' && towards === 'people') {
    scopedRuns.add(audience);
    return { originatorDestination: true };
  }
  let readers: readonly ReaderIdentity[] | undefined;
  if (audience.kind === 'readers') {
    try {
      readers = await audience.readers();
    } catch {
      readers = undefined;
    }
    if (!readers || readers.length === 0) return none;
  }
  const held = new Set<string>();
  for (const label of scoped) {
    try {
      const reaches =
        audience.kind === 'readers'
          ? await authority.labelReachesReaders(label.plugin, label.scope, readers ?? [])
          : await authority.labelReachesOriginator(label.plugin, label.scope, audience.originator);
      if (reaches) held.add(accessScopeLabelCapability(label));
    } catch {
      // Not known to reach them: left out, so the flow refuses.
    }
  }
  return { accessScopes: { held } };
}
