/**
 * ADR 0462 — the real `activate()` of the agent runtime over a stored
 * configuration that still carries the retired helper-model key.
 *
 * It refuses first, before it builds or publishes anything, with an error
 * that names the key to set and that the kernel classifies as
 * `config_key_retired`. What the boot does with that refusal is in
 * `retiredConfigKeyActivation.test.ts`.
 *
 * The retired key is never spelled here; it is read from the one module that
 * spells it.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { activate } from '../packages/harness-agent-runtime/src/plugin.js';
import {
  RETIRED_CONFIG_KEYS,
  RetiredConfigKeyError,
} from '../packages/harness-agent-runtime/src/retiredConfigKeys.js';
import { classifyActivationError, isAdministratorBlockedActivation } from '../src/plugins/activationFailure.js';
import { fakePluginContext } from './_helpers/fakePluginContext.js';

const [RETIRED_KEY] = [...RETIRED_CONFIG_KEYS.keys()] as [string];

describe('ADR 0462 — activate() of the agent runtime with a retired config key', () => {
  it('the real activate() refuses first, names the key to set, and publishes nothing', async () => {
    const { ctx, provided } = fakePluginContext({
      config: { llm_provider: 'anthropic', [RETIRED_KEY]: 'class:fast' },
      services: {},
    });
    await assert.rejects(activate(ctx), (err: unknown) => {
      assert.ok(err instanceof RetiredConfigKeyError);
      assert.equal(err.retiredKey, RETIRED_KEY);
      assert.equal(err.successorKey, 'helper_model');
      assert.match(err.message, /was renamed to 'helper_model' \(ADR 0462\)\. Set 'helper_model' and remove /);
      assert.equal(classifyActivationError(err), 'config_key_retired');
      assert.equal(isAdministratorBlockedActivation(err), true);
      return true;
    });
    assert.equal(provided.size, 0, 'refused before any service was published');
  });

  it('the control: without the key the same context is activated', async (t) => {
    t.mock.method(console, 'log', () => undefined);
    t.mock.method(console, 'warn', () => undefined);
    const { ctx } = fakePluginContext({ config: { llm_provider: 'anthropic', helper_model: 'class:fast' }, services: {} });
    const handle = await activate(ctx);
    await handle.close();
  });
});
