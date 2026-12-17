/**
 * Web Search declares `web_search` a read: a turn that recalled another chat
 * of the same person may still search, although the query can carry what was
 * recalled to the provider (accepted, rule PRV-23). A tool that is still
 * refused tells the trace why: its reason codes and the system, never a label
 * key.
 */

import { strict as assert } from 'node:assert';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import { WEB_SEARCH_TOOL_NAME } from '../../packages/harness-plugin-web-search/src/searchTool.js';
import { readersOf, unionLabels, type DiscretionLabel } from '../../packages/harness-agent-runtime/src/discretion/labels.js';
import type { DiscretionPort } from '../../packages/harness-agent-runtime/src/discretion/port.js';
import { guardIntegrationEgress } from '../../packages/harness-agent-runtime/src/discretion/toolFlow.js';
import { createDiscretionTurnState } from '../../packages/harness-agent-runtime/src/discretion/turnLabels.js';
import type { IntegrationReadership } from '../../packages/harness-agent-runtime/src/discretion/flowRule.js';
import { turnContext } from '../../packages/harness-agent-runtime/src/turnContext.js';
import { loadManifestFromPath } from '../../src/plugins/manifestLoader.js';
import { declaredToolEffect } from '../../src/plugins/toolSideEffects.js';

const WEB_SEARCH = '@idaria/plugin-web-search';
const CRM = '@acme/crm';

async function webSearchManifest() {
  const path = fileURLToPath(new URL('../../packages/harness-plugin-web-search/manifest.yaml', import.meta.url));
  const entry = await loadManifestFromPath(path);
  assert.ok(entry, 'web search manifest did not load');
  return entry.plugin;
}

// The web chat's own context and a Telegram chat of the same person, recalled into the turn.
const OWN_KEY = 'http:personal:user-1';
const telegramChat: DiscretionLabel = { kind: 'context', key: 'telegram:4711', readers: readersOf(['user-1']) };

function guard(port: DiscretionPort, toolName: string, system: string) {
  const discretion = createDiscretionTurnState({
    contextKey: OWN_KEY,
    resolveReaders: async () => readersOf(['user-1']),
    initial: unionLabels([telegramChat]),
  });
  return turnContext.run({ turnId: 't', turnDate: '2026-12-17', discretion }, () =>
    guardIntegrationEgress(port, toolName, { system, effect: 'unknown' }),
  );
}

describe('web search is a read at the integration egress', () => {
  it('the manifest declares `read` for the tool the plugin registers', async () => {
    const plugin = await webSearchManifest();
    assert.equal(plugin.id, WEB_SEARCH);
    assert.equal(declaredToolEffect(plugin, WEB_SEARCH_TOOL_NAME), 'read');
  });

  it('a turn that recalled another chat may search; an undeclared tool may not', async () => {
    const plugin = await webSearchManifest();
    const port: DiscretionPort = {
      declarationOf: async () => undefined,
      labelsOf: async () => new Map(),
      persistLabels: async () => undefined,
      audit: () => undefined,
      toolEffectOf: (system, toolName) => (system === WEB_SEARCH ? declaredToolEffect(plugin, toolName) : 'unknown'),
    };
    assert.equal(await guard(port, WEB_SEARCH_TOOL_NAME, WEB_SEARCH), undefined);
    assert.match((await guard(port, 'crm_create_note', CRM)) ?? '', /was not called/);
  });
});

describe('a refused tool names its reason in the trace', () => {
  const port = (readership?: IntegrationReadership): DiscretionPort => ({
    declarationOf: async () => (readership ? { sensitivity: 'internal', readership } : undefined),
    labelsOf: async () => new Map(),
    persistLabels: async () => undefined,
    audit: () => undefined,
    toolEffectOf: () => 'unknown',
  });

  it('no readership declared: `integration_undeclared` and the system, never the label key', async () => {
    const refusal = (await guard(port(), 'crm_create_note', CRM)) ?? '';
    assert.match(refusal, /Reason for the administrator: integration_undeclared \(system `@acme\/crm`\)\.$/);
    assert.doesNotMatch(refusal, /telegram|4711/);
  });

  it('a readership wider than the recalled chat: `integration_readership`', async () => {
    const everyone: IntegrationReadership = {
      readers: { kind: 'everyone' },
      acceptsSystems: [],
      acceptsClassifications: [],
    };
    const refusal = (await guard(port(everyone), 'crm_create_note', CRM)) ?? '';
    assert.match(refusal, /Reason for the administrator: integration_readership \(system `@acme\/crm`\)\.$/);
  });
});
