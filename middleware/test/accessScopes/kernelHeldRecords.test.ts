/**
 * ADR 0424 §8/§9/§10 — whom a scoped call is for and which labels a turn
 * carries stay the kernel's records: a plugin that is no channel reads the
 * turn and never opens one, the stated run and the authority have no global
 * key, and an API-key run is stated by its entry point only.
 */

import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';

import type { Plugin } from '../../src/api/admin-v1.js';
import type { PluginCatalog, PluginCatalogEntry } from '../../src/plugins/manifestLoader.js';
import { ServiceRegistry } from '../../src/platform/serviceRegistry.js';
import { createPluginContext } from '../../src/platform/pluginContext.js';
import { readOnlyTurnContext } from '../../src/platform/readOnlyTurnContext.js';
import { provideTurnContextService } from '../../src/platform/turnContextService.js';
import {
  currentCallAudience,
  runWithCallAudience,
  setToolAccessAuthority,
} from '../../packages/harness-orchestrator/src/toolAccessScope.js';
import { runWithDispatchCaller } from '../../packages/harness-orchestrator/src/toolCallerContext.js';
import { turnContext } from '../../packages/harness-orchestrator/src/turnContext.js';
import { createDiscretionTurnState } from '../../packages/harness-orchestrator/src/discretion/turnLabels.js';
import type { CallAudience } from '../../packages/harness-orchestrator/src/callAudience.js';

type CtxOpts = Parameters<typeof createPluginContext>[0];

function catalogWith(id: string, kind: string, origin: 'installed' | 'bundled', bundledId = origin === 'bundled'): PluginCatalog {
  const entry = {
    plugin: {
      id,
      kind,
      name: id,
      version: '0.1.0',
      domain: 'test',
      setup_fields: [],
      permissions_summary: { memory_reads: [], memory_writes: [], graph_reads: [], graph_writes: [], network_outbound: [] },
      depends_on: [],
      provides: [],
      requires: [],
      optional_requires: ['turnContext@1'],
    } as unknown as Plugin,
    manifest: {},
    source_path: `/abs/${id}/manifest.yaml`,
    source_kind: 'manifest-v1',
    origin,
  } as unknown as PluginCatalogEntry;
  return {
    list: () => [entry],
    get: (q: string) => (q === id ? entry : undefined),
    isBundledId: () => bundledId,
  } as unknown as PluginCatalog;
}

function turnContextFor(
  id: string,
  kind: string,
  origin: 'installed' | 'bundled' = 'installed',
  bundledId = origin === 'bundled',
): Record<string, unknown> {
  const serviceRegistry = new ServiceRegistry();
  // As production publishes it: the `turnContext@1` facade with the bridge (ADR-0427).
  provideTurnContextService(serviceRegistry, turnContext);
  const ctx = createPluginContext({
    agentId: id,
    vault: { get: async () => undefined, listKeys: async () => [] },
    registry: { has: () => true, list: () => [], get: () => undefined },
    catalog: catalogWith(id, kind, origin, bundledId),
    serviceRegistry,
    nativeToolRegistry: { register: () => () => {}, registerHandler: () => () => {} },
    routeRegistry: { register: () => () => undefined, list: () => [], disposeBySource: () => 0 },
    jobScheduler: { register: () => () => {}, stopForPlugin: () => {} },
    logger: () => {},
  } as unknown as CtxOpts);
  return ctx.services.get<Record<string, unknown>>('turnContext') ?? {};
}

void describe('ADR 0424 — the turn scope stays the kernel’s', () => {
  void it('gives an uploaded plugin that is no channel a read-only turn', async () => {
    const service = turnContextFor('acme-tool', 'integration');
    assert.equal(service['run'], undefined);
    assert.equal(service['runWithChatParticipants'], undefined);
    assert.equal(service['enter'], undefined);
    assert.ok(Object.isFrozen(service));
    const discretion = createDiscretionTurnState({});
    const seen = await turnContext.run({ turnId: 't-1', turnDate: '2026-12-08', discretion }, async () =>
      (service['current'] as () => Record<string, unknown> | undefined)(),
    );
    assert.equal(seen?.['turnId'], 't-1');
    // The `turnContext@1` contract stays readable (ADR-0427).
    for (const name of ['turnId', 'isUnattended', 'toolCall', 'currentTurnId']) {
      assert.equal(typeof service[name], 'function', name);
    }
    assert.equal('discretion' in (seen ?? {}), false, 'the label state is not handed out');
    assert.ok(Object.isFrozen(seen));
  });

  void it('keeps the full service for a channel and for a bundled module', () => {
    assert.equal(typeof turnContextFor('acme-channel', 'channel')['runWithChatParticipants'], 'function');
    assert.equal(typeof turnContextFor('@idaria/bundled', 'integration', 'bundled')['run'], 'function');
  });

  void it('judges an upload that shadows a bundled id as an upload', () => {
    assert.equal(turnContextFor('@idaria/bundled', 'integration', 'installed', true)['run'], undefined);
  });

  void it('reads nothing outside a turn', () => {
    assert.equal(readOnlyTurnContext(turnContext).current(), undefined);
  });
});

void describe('ADR 0424 — no global key, no implicit API-key run', () => {
  afterEach(() => setToolAccessAuthority(undefined));

  void it('keeps the authority and the stated run off globalThis', () => {
    const keys = Object.getOwnPropertySymbols(globalThis).map((symbol) => symbol.description ?? '');
    assert.equal(keys.some((key) => key.startsWith('idaria.accessScopes')), false);
  });

  void it('does not turn a dispatch caller with an API key into an audience', async () => {
    const seen = await runWithDispatchCaller({ principal: 'k1', principalKind: 'api_key', scopes: [] }, async () =>
      currentCallAudience(),
    );
    assert.equal(seen, undefined, 'only the public tool server states an API-key run');
    const stated: CallAudience = { kind: 'unattended', run: 'api_key', ref: 'k1', originator: { apiKeyId: 'k1' } };
    assert.equal(runWithCallAudience(stated, () => currentCallAudience()), stated);
  });
});
