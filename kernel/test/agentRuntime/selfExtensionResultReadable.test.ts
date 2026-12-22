/**
 * #3467 — what the REAL `AgentRuntime` with the REAL Privacy Shield hands the
 * model for `request_self_extension`: it can tell a filed proposal from a
 * refused one, and the rationale it wrote does not come back.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ExtensionTemplate } from '@idaria/plugin-api';
import { NativeToolRegistry } from '@idaria/orchestrator';
import { createPrivacyShieldService } from '@idaria/plugin-privacy-shield/dist/index.js';

import type { Plugin } from '../../src/api/admin-v1.js';
import type { PluginCatalog } from '../../src/plugins/manifestLoader.js';
import { AdminGate } from '../../src/plugins/selfExtension/adminGate.js';
import { createRequestSelfExtensionTool } from '../../src/plugins/selfExtension/requestSelfExtensionTool.js';
import { SelfExtendRegistry } from '../../src/plugins/selfExtension/selfExtendRegistry.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHolders.js';
import { scriptedModel } from '../_helpers/scriptedModel.js';

const PLUGIN = '@example/fleet';
const TOOL = 'request_self_extension';
const TEMPLATES = ['mileage.report', 'a', 'b', 'c', 'd', 'e'];

function template(id: string): ExtensionTemplate {
  return { id, title: id, description: id, paramsSchema: { type: 'object' } };
}

const plugin = {
  id: PLUGIN,
  depends_on: [],
  permissions_summary: { memory_reads: [], memory_writes: [], graph_reads: [], graph_writes: [], network_outbound: [] },
} as unknown as Plugin;

/** Asks for `mileage.report` while `pending` proposals wait; returns the tool result the model reads. */
async function resultWith(pending: readonly string[]): Promise<{ content: string; isError: boolean; filed: number }> {
  const gate = new AdminGate();
  const selfExtendRegistry = new SelfExtendRegistry();
  selfExtendRegistry.register(PLUGIN, TEMPLATES.map(template));
  const tool = createRequestSelfExtensionTool({
    gate,
    pluginCatalog: { get: (id: string) => (id === PLUGIN ? { plugin } : undefined) } as unknown as PluginCatalog,
    selfExtendRegistry,
  });
  for (const templateId of pending) await tool.handler({ targetPluginId: PLUGIN, rationale: 'r', templateId });
  const before = gate.list({ pluginId: PLUGIN, status: 'pending' }).length;
  assert.equal(before, pending.length);

  const nativeToolRegistry = new NativeToolRegistry();
  nativeToolRegistry.register(TOOL, { handler: tool.handler, spec: tool.spec, promptDoc: tool.promptDoc });
  const model = scriptedModel();
  model.script(
    {
      tool: TOOL,
      input: { targetPluginId: PLUGIN, rationale: 'Erika Mustermann needs it', templateId: 'mileage.report' },
    },
    { text: 'Fertig.' },
  );
  const runtime = new AgentRuntime({
    provider: model.provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 3,
    domainTools: [],
    nativeToolRegistry,
    privacyShield: () => createPrivacyShieldService({ readConfig: () => undefined }),
  } as ConstructorParameters<typeof AgentRuntime>[0]);
  await runtime.runTurn({ userMessage: 'Trag bitte den neuen Kilometerstand ein.' });

  const part = model.requests[1]!.messages
    .flatMap((m) => (typeof m.content === 'string' ? [] : m.content))
    .find((p) => p.type === 'tool_result');
  assert.ok(part && part.type === 'tool_result');
  return {
    content: typeof part.content === 'string' ? part.content : JSON.stringify(part.content),
    isError: part.isError === true,
    filed: gate.list({ pluginId: PLUGIN, status: 'pending' }).length - before,
  };
}

describe('request_self_extension behind the Privacy Shield (#3467)', () => {
  it('a filed proposal is a readable receipt without the rationale', async () => {
    const { content, isError, filed } = await resultWith([]);
    assert.equal(filed, 1);
    assert.equal(isError, false);
    const receipt = JSON.parse(content) as Record<string, string>;
    assert.equal(receipt['status'], 'pending_approval');
    assert.equal(receipt['templateId'], 'mileage.report');
    assert.doesNotMatch(content, /Mustermann/);
  });

  it('a template that is already pending is a readable error', async () => {
    const { content, isError, filed } = await resultWith(['mileage.report']);
    assert.equal(filed, 0);
    assert.equal(isError, true);
    assert.match(content, /^Error: .*'mileage\.report'.*already pending.*No additional proposal was created/);
  });

  it('the pending cap is a readable error', async () => {
    const { content, isError, filed } = await resultWith(['a', 'b', 'c', 'd', 'e']);
    assert.equal(filed, 0);
    assert.equal(isError, true);
    assert.match(content, /^Error: Too many pending .*\(5\)\. No proposal was created/);
  });
});
