/**
 * Spec 2042 §5.10, ADR-0014 (S3c) — the kernel has no runtime for the retired
 * kind `agent`. A package of that kind still installed from before is left
 * `errored` with the code `kind_retired`, at boot and on every reactivation;
 * it never crashes the boot and keeps its config for the version that
 * replaces it.
 */

import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

import { activationResultOf, classifyActivationError } from '../src/plugins/activationFailure.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { blockRetiredAgentPlugins, noRuntimeError, RetiredPluginKindError } from '../src/plugins/retiredAgentPlugins.js';
import { retiredManifestKind } from '../src/plugins/retiredPluginKinds.js';

const AGENT = 'de.byte5.agent.legacy';
const TOOL = '@idaria/integration-odoo';

/** `gone` — ids whose package declares a kind the loader rejects as retired
 *  (ADR 0458): no catalog entry, only the kind it declared. */
function catalog(kinds: Record<string, string>, gone: Record<string, string> = {}) {
  return {
    get: (id: string) => (kinds[id] ? ({ plugin: { id, kind: kinds[id] } } as never) : undefined),
    retiredKindOf: (id: string) => {
      const retired = retiredManifestKind(gone[id]);
      return retired ? { ...retired, pluginId: id, source_path: `/data/${id}/manifest.yaml` } : undefined;
    },
  };
}

async function registryWith(...ids: string[]): Promise<InMemoryInstalledRegistry> {
  const registry = new InMemoryInstalledRegistry();
  for (const id of ids) {
    await registry.register({
      id,
      installed_version: '0.1.0',
      installed_at: new Date().toISOString(),
      status: 'active',
      config: { region: 'eu' },
    });
  }
  return registry;
}

describe('retired agent plugins (S3c)', () => {
  it('records an installed agent plugin as errored with kind_retired and a message that says what to do', async () => {
    const registry = await registryWith(AGENT, TOOL);
    const logs: string[] = [];
    const blocked = await blockRetiredAgentPlugins({
      registry,
      catalog: catalog({ [AGENT]: 'agent', [TOOL]: 'integration' }),
      log: (m) => logs.push(m),
    });

    assert.deepEqual(blocked, [AGENT]);
    const result = activationResultOf(registry.get(AGENT));
    assert.equal(result?.state, 'errored');
    assert.equal(result?.error_code, 'kind_retired');
    assert.match(result?.error ?? '', /retired kind 'agent'.*update it .* or uninstall it/);
    assert.deepEqual(registry.get(AGENT)?.config, { region: 'eu' }, 'its config stays for the replacing version');
    assert.equal(registry.get(TOOL)?.status, 'active', 'other plugins are untouched');
    assert.equal(logs.length, 1);
  });

  it('ADR 0458: records an installed plugin of a kind that is gone, and says which kind to update to', async () => {
    const GONE = '@idaria/llm-legacy';
    const registry = await registryWith(GONE, TOOL);
    const logs: string[] = [];
    const blocked = await blockRetiredAgentPlugins({
      registry,
      catalog: catalog({ [TOOL]: 'integration' }, { [GONE]: 'extension' }),
      log: (m) => logs.push(m),
    });

    assert.deepEqual(blocked, [GONE]);
    const result = activationResultOf(registry.get(GONE));
    assert.equal(result?.state, 'errored');
    assert.equal(result?.error_code, 'kind_retired');
    assert.match(result?.error ?? '', /retired kind 'extension'.*update it to a version of kind 'system-function' or 'model', or uninstall it/);
    assert.deepEqual(registry.get(GONE)?.config, { region: 'eu' }, 'its config stays for the replacing version');
    assert.equal(registry.get(TOOL)?.status, 'active');
    assert.equal(logs.length, 1);
  });

  it('leaves an inactive plugin of a retired kind inactive, for agent and for a kind that is gone', async () => {
    const GONE = '@idaria/llm-legacy';
    const registry = await registryWith(AGENT, GONE);
    for (const id of [AGENT, GONE]) {
      const entry = registry.get(id);
      assert.ok(entry);
      await registry.register({ ...entry, status: 'inactive' });
    }
    const logs: string[] = [];
    const blocked = await blockRetiredAgentPlugins({
      registry,
      catalog: catalog({ [AGENT]: 'agent' }, { [GONE]: 'extension' }),
      log: (m) => logs.push(m),
    });

    assert.deepEqual(blocked, []);
    for (const id of [AGENT, GONE]) {
      assert.equal(registry.get(id)?.status, 'inactive');
      assert.equal(registry.get(id)?.last_activation_error ?? null, null);
    }
    assert.equal(logs.length, 2, 'each is still reported at boot');
    assert.ok(logs.every((m) => /retired kind/.test(m) && /stays inactive/.test(m)));
  });

  it('leaves an entry that is errored for another reason as it is, and records kind_retired again over its own', async () => {
    const GONE = '@idaria/llm-legacy';
    const OWN = '@idaria/llm-own';
    const registry = await registryWith(AGENT, GONE, OWN);
    await registry.markActivationBlocked(AGENT, { message: 'two providers', code: 'provider_conflict' });
    await registry.markActivationBlocked(GONE, { message: 'two providers', code: 'provider_conflict' });
    await registry.markActivationBlocked(OWN, { message: 'from the last boot', code: 'kind_retired' });
    const logs: string[] = [];
    const blocked = await blockRetiredAgentPlugins({
      registry,
      catalog: catalog({ [AGENT]: 'agent' }, { [GONE]: 'extension', [OWN]: 'extension' }),
      log: (m) => logs.push(m),
    });

    assert.deepEqual(blocked, [OWN]);
    for (const id of [AGENT, GONE]) {
      const result = activationResultOf(registry.get(id));
      assert.equal(result?.state, 'errored');
      assert.equal(result?.error_code, 'provider_conflict');
      assert.equal(result?.error, 'two providers');
    }
    assert.match(activationResultOf(registry.get(OWN))?.error ?? '', /retired kind 'extension'/);
    assert.equal(logs.length, 3, 'each is still reported at boot');
    assert.equal(logs.filter((m) => /earlier block 'provider_conflict' stays/.test(m)).length, 2);
  });

  it('ADR 0459: records an installed plugin of the former kind `system-module` and names `system-function`', async () => {
    const FORMER = '@idaria/ui-orchestrator';
    const registry = await registryWith(FORMER, TOOL);
    const blocked = await blockRetiredAgentPlugins({
      registry,
      catalog: catalog({ [TOOL]: 'integration' }, { [FORMER]: 'system-module' }),
      log: () => undefined,
    });

    assert.deepEqual(blocked, [FORMER]);
    const result = activationResultOf(registry.get(FORMER));
    assert.equal(result?.state, 'errored');
    assert.equal(result?.error_code, 'kind_retired');
    assert.match(result?.error ?? '', /retired kind 'system-module'.*update it to a version of kind 'system-function', or uninstall it/);
    assert.deepEqual(registry.get(FORMER)?.config, { region: 'eu' }, 'its config stays for the replacing version');
    assert.equal(registry.get(TOOL)?.status, 'active');
  });

  it('never throws when the registry write fails, and goes on with the next plugin', async () => {
    const written: string[] = [];
    const registry = {
      list: () => [{ id: 'a.one' }, { id: 'a.two' }] as never,
      markActivationBlocked: async (id: string) => {
        if (id === 'a.one') throw new Error('disk full');
        written.push(id);
      },
    };
    const logs: string[] = [];
    const blocked = await blockRetiredAgentPlugins({
      registry,
      catalog: catalog({ 'a.one': 'agent', 'a.two': 'agent' }),
      log: (m) => logs.push(m),
    });
    assert.deepEqual(blocked, ['a.two']);
    assert.deepEqual(written, ['a.two']);
    assert.ok(logs.some((m) => m.includes("could not record 'a.one'") && m.includes('disk full')));
  });

  it('a reactivation throws an error the install service classifies as kind_retired', () => {
    assert.equal(classifyActivationError(new RetiredPluginKindError(AGENT)), 'kind_retired');
    assert.equal(classifyActivationError(noRuntimeError(AGENT, 'agent')), 'kind_retired');
    // ADR 0458 — the kind the loader kept of a rejected manifest.
    const gone = noRuntimeError('@idaria/llm-legacy', 'extension');
    assert.equal(classifyActivationError(gone), 'kind_retired');
    assert.match(gone.message, /retired kind 'extension'/);
  });

  it('a plugin the catalog does not know is not reported as a retired agent plugin', () => {
    const err = noRuntimeError('@acme/missing', undefined);
    assert.equal(classifyActivationError(err), 'unknown');
    assert.match(err.message, /not in the plugin catalog/);
  });

  it('the boot records them after the errored-plugin retry and before the tool runtime starts', () => {
    const source = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
    const retry = source.indexOf('await retryErroredPlugins(');
    const retired = source.indexOf('await blockRetiredAgentPlugins(');
    const toolBoot = source.indexOf('await toolPluginRuntime.activateAllInstalled()');
    assert.ok(retry > 0 && retired > retry, 'after the retry, which may lift `errored` to `active`');
    assert.ok(toolBoot > retired, 'before any runtime or capability resolution reads the registry');
    assert.equal(source.includes('DynamicAgentRuntime'), false, 'no agent runtime is wired');
    assert.equal(
      source.match(
        /throw noRuntimeError\(\s*agentId,\s*kind \?\? pluginCatalog\.retiredKindOf\(agentId\)\?\.kind,\s*pluginCatalog\.retiredManifestNameOf\(agentId\),\s*\)/g,
      )?.length,
      2,
      'install and update refuse to start one, whether the catalog knows the kind or the loader rejected it',
    );
  });
});
