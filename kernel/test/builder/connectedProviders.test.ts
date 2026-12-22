import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  connectedProviders,
  type ConnectedProvidersDeps,
} from '../../src/plugins/builder/connectedProviders.js';

const IDS = ['anthropic', 'openai', 'claude-cli', 'ollama'];

async function connected(overrides: Partial<ConnectedProvidersDeps> = {}): Promise<string[]> {
  const keyless = { label: 'keyless', policy: { requiresApiKey: false } };
  return [
    ...(await connectedProviders(IDS, {
      catalog: { get: (id) => (id === 'claude-cli' || id === 'ollama' ? keyless : { label: id }) },
      getSecret: async () => undefined,
      anthropicEnvKey: undefined,
      subscriptionCliLoggedIn: async () => false,
      ...overrides,
    })),
  ];
}

describe('connectedProviders', () => {
  it('counts the subscription CLI only with its login (#3455)', async () => {
    assert.deepEqual(await connected(), ['ollama']);
    assert.deepEqual(await connected({ subscriptionCliLoggedIn: async () => true }), ['claude-cli', 'ollama']);
  });

  it('counts a provider with a stored key, and Anthropic also with the key of the environment', async () => {
    const getSecret = async (key: string) => (key.includes('openai') ? 'sk-test' : undefined);
    assert.deepEqual(await connected({ getSecret }), ['openai', 'ollama']);
    assert.deepEqual(await connected({ anthropicEnvKey: ' ' }), ['ollama']);
    assert.deepEqual(await connected({ anthropicEnvKey: 'sk-ant' }), ['anthropic', 'ollama']);
  });
});
