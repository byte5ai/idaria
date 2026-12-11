// The model the workforce planner runs on: the instance's main model on the
// active provider, resolved per request so a changed provider or key applies
// at once. This file reaches no backend itself: it hands the request to the
// resolved provider, whose adapter passes the model gateway (`admitModelCall`)
// in the administrator job the route was started in (`WORKFORCE_PLAN`, ADR-0017,
// `adminJobRoutes.ts`). The provider is wrapped for the usage ledger, so a
// plan's tokens are recorded under the source `workforce-plan`.

import {
  collectText,
  resolveConfiguredModel,
  resolveLlmProvider,
  textMessage,
  type LlmProviderCatalog,
} from '@idaria/llm-provider';

import { withProviderUsageTracking } from '@idaria/usage-telemetry';

import type { InstalledRegistry } from '../plugins/installedRegistry.js';
import { AGENT_RUNTIME_PLUGIN_ID } from '../plugins/capabilityPlugins.js';
import type { SecretVault } from '../secrets/vault.js';
import type { WorkforcePlanModel } from './workforcePlanGenerator.js';

const DEFAULT_PROVIDER_ID = 'anthropic';
/** The origin of a plan's model calls in the usage ledger. */
export const WORKFORCE_PLAN_USAGE_SOURCE = 'workforce-plan';
/** A plan for twelve agents with instructions fits well inside this. */
const PLAN_MAX_TOKENS = 12_000;
const PLAN_TIMEOUT_MS = 150_000;

/** Used when `orchestrator_model` does not resolve on the active provider. */
function fallbackModelFor(providerId: string): string {
  switch (providerId) {
    case 'openai':
      return 'gpt-4o';
    case 'mistral':
      return 'mistral-large-latest';
    default:
      return 'claude-sonnet-4-5';
  }
}

export interface WorkforcePlanModelDeps {
  readonly vault: Pick<SecretVault, 'get'>;
  readonly installedRegistry: Pick<InstalledRegistry, 'get'>;
  readonly llmProviderCatalog?: LlmProviderCatalog;
}

/**
 * The call, given up at the timeout or when `signal` aborts. Both also abort
 * the provider request (`LlmRequest.signal`), so an abandoned plan stops
 * costing tokens where the adapter can cancel; the race keeps the promise
 * bounded where it cannot.
 */
export async function withAbort<T>(call: (signal: AbortSignal) => Promise<T>, ms: number, signal: AbortSignal | undefined): Promise<T> {
  // A referenced timer, not `AbortSignal.timeout` (unreferenced): a call that
  // holds no handle of its own must still end at the timeout instead of
  // leaving the promise pending once the event loop has nothing else to do.
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), ms);
  const combined = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () =>
      reject(
        new Error(
          timeout.signal.aborted
            ? `the workforce planner's model call exceeded ${String(ms)} ms`
            : 'the workforce planner\'s model call was aborted',
        ),
      );
    if (combined.aborted) onAbort();
    else combined.addEventListener('abort', onAbort, { once: true });
  });
  // Handled by the race below; this keeps a synchronous throw of `call` from
  // leaving the rejection unobserved.
  aborted.catch(() => undefined);
  try {
    return await Promise.race([call(combined), aborted]);
  } finally {
    clearTimeout(timer);
    if (onAbort) combined.removeEventListener('abort', onAbort);
  }
}

/** `undefined` when the instance has no usable model access. */
export async function resolveWorkforcePlanModel(deps: WorkforcePlanModelDeps): Promise<WorkforcePlanModel | undefined> {
  const config = deps.installedRegistry.get(AGENT_RUNTIME_PLUGIN_ID)?.config ?? {};
  const rawProvider = config['llm_provider'];
  const providerId = typeof rawProvider === 'string' && rawProvider.trim() ? rawProvider.trim() : DEFAULT_PROVIDER_ID;
  const rawModel = config['orchestrator_model'];
  const resolved = typeof rawModel === 'string' ? resolveConfiguredModel(rawModel, providerId) : undefined;
  const model = resolved || fallbackModelFor(providerId);
  const resolvedProvider = await resolveLlmProvider({
    providerId,
    getSecret: (key) => deps.vault.get(AGENT_RUNTIME_PLUGIN_ID, key),
    ...(deps.llmProviderCatalog ? { catalog: deps.llmProviderCatalog } : {}),
    maxRetries: 2,
  });
  if (!resolvedProvider) return undefined;
  const provider = withProviderUsageTracking(resolvedProvider, { source: WORKFORCE_PLAN_USAGE_SOURCE });
  return {
    modelId: model,
    async complete({ system, user, signal }) {
      const response = await withAbort(
        (combined) =>
          provider.complete({ model, system, messages: [textMessage('user', user)], maxTokens: PLAN_MAX_TOKENS, signal: combined }),
        PLAN_TIMEOUT_MS,
        signal,
      );
      return collectText(response.content);
    },
  };
}
