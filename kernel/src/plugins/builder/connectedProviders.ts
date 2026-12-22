import { readProviderApiKey } from '@idaria/llm-provider';

import type { LlmProviderCatalogView } from '../../platform/pluginLlmReadiness.js';
import { SUBSCRIPTION_CLI_PROVIDER } from '../../platform/providerAssignment.js';

export interface ConnectedProvidersDeps {
  readonly catalog: LlmProviderCatalogView;
  readonly getSecret: (key: string) => Promise<string | undefined>;
  /** `ANTHROPIC_API_KEY` of the environment. */
  readonly anthropicEnvKey: string | undefined;
  /** The check the Builder's provider resolver makes before a CLI turn. */
  readonly subscriptionCliLoggedIn: () => Promise<boolean>;
}

/**
 * The providers of `providerIds` that could serve a Builder turn now: with a
 * key, without the need for one, or, for the subscription CLI, with its login.
 */
export async function connectedProviders(
  providerIds: readonly string[],
  deps: ConnectedProvidersDeps,
): Promise<ReadonlySet<string>> {
  const isConnected = async (id: string): Promise<boolean> => {
    if (id === SUBSCRIPTION_CLI_PROVIDER) return deps.subscriptionCliLoggedIn();
    if (deps.catalog.get(id)?.policy?.requiresApiKey === false) return true;
    if (await readProviderApiKey(deps.getSecret, id)) return true;
    return id === 'anthropic' && (deps.anthropicEnvKey ?? '').trim().length > 0;
  };
  const connected = await Promise.all(providerIds.map(isConnected));
  return new Set(providerIds.filter((_, index) => connected[index]));
}
