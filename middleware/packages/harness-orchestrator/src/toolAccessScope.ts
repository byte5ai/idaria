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
 * the running agent turn's record, else the run a kernel entry point stated
 * (the public tool server states an API-key run the same way). The decision itself — who
 * holds a scope — is the kernel's (`src/accessScopes`), installed here as the
 * {@link ToolAccessAuthority}. Without an authority nothing is held.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import type { AccessScopeHolding, AccessScopeRefusalReason, NativeToolHandler } from '@idaria/plugin-api';

import type { CallAudience, ReaderIdentity, RunOriginator, UnattendedRunKind } from './callAudience.js';
import { currentAgentTurnAccess, turnContext } from './turnContext.js';
import { runGeneratorInStore } from './generatorInStore.js';
import { consumerHandles, oneTimeHandle } from './bootHandles.js';
import { accessScopeLabelCapability, type LabelSet } from './discretion/labels.js';
import { addTurnLabels } from './discretion/turnLabels.js';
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

/**
 * Held in this module only, not under a global key. #2716 / ADR 0442 — its
 * setter is a boot handle the kernel takes once ({@link installToolAccessAuthority}).
 */
let authorityHolder: ToolAccessAuthority | undefined;

/** Installs (or, with `undefined`, removes) the authority. */
export type ToolAccessAuthoritySetter = (authority: ToolAccessAuthority | undefined) => void;

/** #2716 / ADR 0442 — the authority's setter, for the kernel's boot only. Not in the package index. */
export const installToolAccessAuthority = oneTimeHandle<ToolAccessAuthoritySetter>(
  'tool access authority',
  (authority) => {
    authorityHolder = authority;
  },
);

function installedAuthority(): ToolAccessAuthority | undefined {
  return authorityHolder;
}

/** Runs a kernel entry point stated around work that opens no agent turn.
 *  Module-private, like the agent-turn record: not under a global key. */
const runAudiences = new AsyncLocalStorage<CallAudience>();

/**
 * Runs `fn` as work for `audience`. An agent turn opened inside takes it over
 * as its own record.
 */
export type CallAudienceRunner = <T>(audience: CallAudience, fn: () => T) => T;

/** The holders of the audience opener: the kernel's entry points, the fact check's judge, and the kernel's boot slot. */
const CALL_AUDIENCE_SLOTS = [
  'conductor',
  'consultation',
  'kernel',
  'publicMcp',
  'routines',
  'triggerTools',
  'triggers',
  'factCheck',
] as const;
export type CallAudienceSlot = (typeof CALL_AUDIENCE_SLOTS)[number];

/**
 * #2716 / ADR 0442 — the opener of a stated run audience. Each holder takes
 * its slot when its module loads: the kernel's entry points (Conductor,
 * consultation broker, public MCP endpoint, routine runner, trigger executor
 * and trigger tools) and the fact check's judge. `kernel` is the kernel's boot
 * slot, closed at boot. Not in the package index.
 */
export const installCallAudiences = consumerHandles<CallAudienceSlot, CallAudienceRunner, 'factCheck'>(
  'call audience',
  CALL_AUDIENCE_SLOTS,
  (audience, fn) => runAudiences.run(audience, fn),
  { factCheck: 'fact check service' },
);

/** The audience a run entry point stated around the current call, if any. */
export function statedRunAudience(): CallAudience | undefined {
  return runAudiences.getStore();
}

/**
 * ADR 0424 §4 — the account a web session was minted for (`users.id`, session
 * claim `uid`), bound to the session's User-Cluster id (`idaria_user_id`).
 * The kernel's web chat routes state it around the turn they start. A web
 * chat turn's reader is this account, an administrator when it is active and
 * stands; the turn's own user id is the cluster id, another namespace that
 * names no account. The account counts only for the turn whose user id is
 * this cluster id, so asynchronous work that starts later under the same
 * context inherits nothing. Module-private, like {@link runAudiences}: not
 * part of the turn scope plugins read.
 */
export interface WebSessionAccount {
  /** `users.id` of the session's account. */
  readonly accountId: string;
  /** The session's User-Cluster id, the web turn's `userId`. */
  readonly clusterId: string;
}

const webSessionAccounts = new AsyncLocalStorage<WebSessionAccount | null>();

/** Runs work for a web session's account. A session that names none states
 *  none, so nothing from an enclosing scope carries over. */
export interface WebSessionAccountRunners {
  run<T>(account: WebSessionAccount | undefined, fn: () => T): T;
  /** {@link WebSessionAccountRunners.run} for a stream, every step. */
  runGenerator<T>(account: WebSessionAccount | undefined, make: () => AsyncIterable<T>): AsyncGenerator<T>;
}

/**
 * #2716 / ADR 0442 — the web chat routes' opener (`chatRoutes`, taken when
 * that module loads); `kernel` is the kernel's boot slot. Not in the package
 * index.
 */
export const installWebSessionAccounts = consumerHandles<'chatRoutes' | 'kernel', WebSessionAccountRunners, 'chatRoutes'>(
  'web session account',
  ['chatRoutes', 'kernel'],
  {
    run: (account, fn) => webSessionAccounts.run(account ?? null, fn),
    runGenerator: <T>(account: WebSessionAccount | undefined, make: () => AsyncIterable<T>) =>
      runGeneratorInStore<WebSessionAccount | null, T>(webSessionAccounts, account ?? null, make),
  },
  { chatRoutes: 'chat routes' },
);

/** Kernel only: the web session's account stated around the current call. */
export function currentWebSessionAccount(): WebSessionAccount | undefined {
  return webSessionAccounts.getStore() ?? undefined;
}

/** Whom the current call is for, by the kernel's records; `undefined`: nobody. */
export function currentCallAudience(): CallAudience | undefined {
  const turn = currentAgentTurnAccess();
  if (turn) return turn;
  return runAudiences.getStore();
}

/**
 * ADR 0424 §9 — who becomes the originator of a routine or trigger the
 * current call creates: the sender of the turn a person's message started,
 * or the originator of the unattended run that creates it. `undefined`:
 * nobody on record, so the new run will hold no scope.
 */
export function currentOriginatorCandidate(): RunOriginator | undefined {
  const audience = currentCallAudience();
  if (!audience || audience.kind === 'closed') return undefined;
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
 *  them, a plugin read scoped data in them, or their answer went out with a
 *  scope label). */
const scopedRuns = new WeakSet<CallAudience>();

/**
 * Whether work done for `audience` brought scoped data into what it
 * delivers. A routine run that did is not reused as conversation context
 * (ADR-0279): the delivery would be read again without its label.
 */
export function carriedScopedData(audience: CallAudience): boolean {
  return scopedRuns.has(audience);
}

/**
 * ADR 0424 §10 — scoped data entered the running call: the turn's label set
 * gets the scope, and the run is marked as carrying scoped data. Called by
 * the registry's wrapper after a scoped tool ran, and by
 * `ctx.accessScopes.turnAudienceHolds` when it answered `held` (the plugin
 * serves that scope's data now).
 */
export function markScopedResult(pluginId: string, scopeId: string): void {
  const audience = currentCallAudience();
  if (audience) scopedRuns.add(audience);
  addTurnLabels([{ kind: 'access_scope', plugin: pluginId, scope: scopeId }]);
}

/**
 * One `unattended_use` row per run and scope. Keyed by the run's audience
 * object (one per run); the write in flight is shared, so two concurrent
 * calls of a run write one row and both wait for it.
 */
const recordedUses = new WeakMap<CallAudience, Map<string, Promise<void>>>();

/** A short, content-free reference to whom a call was for, for the log. */
function audienceRef(audience: CallAudience | undefined): string {
  if (!audience) return 'nobody';
  if (audience.kind === 'closed') return `closed:${audience.why}`;
  return audience.kind === 'readers' ? 'readers' : `${audience.run}:${audience.ref ?? '?'}`;
}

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
  if (audience.kind === 'closed') return { outcome: 'refused', reason: 'unavailable' };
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
  if (!audience.originator) return { outcome: 'refused', reason: 'no_originator' };
  const decision = await authority.forOriginator(pluginId, scopeId, audience.originator);
  if (decision.outcome === 'refused') return decision;
  // How the originator holds it is part of the row; an answer without it is
  // not one the kernel gave.
  if (decision.via === undefined) return { outcome: 'refused', reason: 'unavailable' };
  const writes = recordedUses.get(audience) ?? new Map<string, Promise<void>>();
  recordedUses.set(audience, writes);
  const key = `${pluginId}\u0000${scopeId}`;
  let write = writes.get(key);
  if (!write) {
    const ctx = turnContext.current();
    write = authority.recordUnattendedUse({
      pluginId,
      scopeId,
      ...(toolName !== undefined ? { toolName } : {}),
      ...(ctx?.agentSlug ? { agentSlug: ctx.agentSlug } : {}),
      run: audience.run,
      ...(audience.ref !== undefined ? { ref: audience.ref } : {}),
      originator: audience.originator,
      via: decision.via,
    });
    writes.set(key, write);
  }
  try {
    await write;
  } catch {
    // Not written: the next call tries again, and this one is refused.
    if (writes.get(key) === write) writes.delete(key);
    return { outcome: 'refused', reason: 'unavailable' };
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
      console.warn(
        `[access-scopes] tool refused: plugin=${pluginId} scope=${scopeId} tool=${toolName} reason=${check.reason} for=${audienceRef(currentCallAudience())}`,
      );
      return ACCESS_SCOPE_TOOL_REFUSAL;
    }
    const result = await handler(input, context);
    markScopedResult(pluginId, scopeId);
    return result;
  };
}

/**
 * ADR 0424 §9/§10 — the scopes the recipients of an egress from the current
 * call hold, for the scope labels of `labels`:
 *
 *  - readers on record: the scopes every one of them holds;
 *  - an unattended run: the scopes its originator holds NOW. The readers of
 *    the destination the originator fixed are not asked (§9), the originator
 *    always is: a label the originator does not hold (recalled from elsewhere,
 *    seeded into a trigger, contributed by a colleague) does not go out;
 *  - nobody on record, or no authority: none.
 *
 * Empty object when `labels` holds no scope label: nothing to decide.
 */
export async function scopeEgressFor(labels: LabelSet): Promise<{ readonly accessScopes?: AccessScopeAllowance }> {
  const scoped = labels.labels.filter(
    (label): label is Extract<typeof label, { kind: 'access_scope' }> => label.kind === 'access_scope',
  );
  if (scoped.length === 0) return {};
  const none = { accessScopes: { held: new Set<string>() } };
  const authority = installedAuthority();
  const audience = currentCallAudience();
  if (!authority || !audience || audience.kind === 'closed') return none;
  let readers: readonly ReaderIdentity[] | undefined;
  if (audience.kind === 'readers') {
    try {
      readers = await audience.readers();
    } catch {
      readers = undefined;
    }
    if (!readers || readers.length === 0) return none;
  } else {
    // What an unattended run sends out carries scoped data.
    scopedRuns.add(audience);
  }
  const reached = await Promise.all(
    scoped.map(async (label) => {
      try {
        return audience.kind === 'readers'
          ? await authority.labelReachesReaders(label.plugin, label.scope, readers ?? [])
          : await authority.labelReachesOriginator(label.plugin, label.scope, audience.originator);
      } catch {
        // Not known to reach them: left out, so the flow refuses.
        return false;
      }
    }),
  );
  return { accessScopes: { held: new Set(scoped.filter((_, i) => reached[i]).map(accessScopeLabelCapability)) } };
}
