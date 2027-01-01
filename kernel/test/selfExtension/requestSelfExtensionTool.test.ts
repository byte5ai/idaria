import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { createRequestSelfExtensionTool } from '../../src/plugins/selfExtension/requestSelfExtensionTool.js';
import { AdminGate } from '../../src/plugins/selfExtension/adminGate.js';
import { SelfExtensionAudit } from '../../src/plugins/selfExtension/audit.js';
import { SelfExtendRegistry } from '../../src/plugins/selfExtension/selfExtendRegistry.js';
import type { PluginCatalog } from '../../src/plugins/manifestLoader.js';
import type { NotificationRouter } from '../../src/platform/notificationRouter.js';
import type { ExtensionTemplate } from '@idaria/plugin-api';
import type { Plugin } from '../../src/api/admin-v1.js';
import { openAgentTurn } from '../_helpers/kernelBootHandles.js';
import { GRANTS_EVERYTHING } from '../_helpers/kernelAgentTurn.js';

const AGENT = 'de.byte5.integration.dynamics-crm';

function dynPlugin(): Plugin {
  return {
    id: AGENT,
    depends_on: [],
    privacy_class: 'strict',
    permissions_summary: {
      memory_reads: [], memory_writes: [], graph_reads: [], graph_writes: [],
      network_outbound: ['api.dynamics.com'],
    },
  } as unknown as Plugin;
}

const DELTA: ExtensionTemplate = {
  id: 'odata.delta',
  title: 'Delta',
  description: 'change tracking',
  paramsSchema: { type: 'object' },
  requires: { networkOutbound: ['api.dynamics.com'] },
};

function setup(opts: { template?: ExtensionTemplate; withTemplates?: boolean } = {}) {
  let n = 0;
  const gate = new AdminGate({ now: () => 1, genId: () => `q${++n}` });
  const registry = new SelfExtendRegistry();
  if (opts.withTemplates !== false) registry.register(AGENT, [opts.template ?? DELTA]);
  const catalog = {
    get: (id: string) => (id === AGENT ? { plugin: dynPlugin() } : undefined),
  } as unknown as PluginCatalog;
  const notes: string[] = [];
  const notificationRouter = {
    dispatch: async (pluginId: string) => { notes.push(pluginId); return { delivered: [], failed: [] }; },
  } as unknown as NotificationRouter;
  const tool = createRequestSelfExtensionTool({ gate, pluginCatalog: catalog, selfExtendRegistry: registry, notificationRouter });
  return { gate, tool, notes };
}

describe('request_self_extension (auto-author tool)', () => {
  it('submits a pending proposal + notifies the admin', async () => {
    const { gate, tool, notes } = setup();
    const out = await tool.handler({ targetPluginId: AGENT, rationale: 'delta needed', templateId: 'odata.delta', params: { entitySet: 'salesorders' } });
    assert.match(out, /PENDING administrator approval/);
    assert.equal(gate.list({ pluginId: AGENT, status: 'pending' }).length, 1);
    assert.deepEqual(notes, [AGENT]);
  });

  it('dedupes a second identical-template request', async () => {
    const { tool } = setup();
    await tool.handler({ targetPluginId: AGENT, rationale: 'r', templateId: 'odata.delta', params: {} });
    const out = await tool.handler({ targetPluginId: AGENT, rationale: 'r', templateId: 'odata.delta', params: {} });
    assert.match(out, /already pending/);
  });

  it('rejects an unknown plugin', async () => {
    const { tool } = setup();
    const out = await tool.handler({ targetPluginId: 'de.byte5.nope', rationale: 'r', templateId: 'odata.delta' });
    assert.match(out, /No installed plugin/);
  });

  it('rejects a plugin without self-extend templates', async () => {
    const { tool } = setup({ withTemplates: false });
    const out = await tool.handler({ targetPluginId: AGENT, rationale: 'r', templateId: 'odata.delta' });
    assert.match(out, /does not support self-extension/);
  });

  it('reports an auto-denied escalation without leaving a pending proposal', async () => {
    const greedy: ExtensionTemplate = { ...DELTA, requires: { graphWrites: ['odoo:invoices:*'] } };
    const { gate, tool } = setup({ template: greedy });
    const out = await tool.handler({ targetPluginId: AGENT, rationale: 'grab', templateId: 'odata.delta' });
    assert.match(out, /auto-denied/);
    assert.equal(gate.list({ pluginId: AGENT, status: 'pending' }).length, 0);
  });

  it('requires the mandatory fields', async () => {
    const { tool } = setup();
    const out = await tool.handler({ targetPluginId: AGENT });
    assert.match(out, /needs targetPluginId, rationale and templateId/);
  });
});

describe('#3349 request_self_extension records who asked, from the kernel turn', () => {
  /** Like `setup()`, with the audit trail in reach. */
  function setupWithAudit() {
    const audit = new SelfExtensionAudit({ now: () => 1 });
    const gate = new AdminGate({ now: () => 1, audit });
    const registry = new SelfExtendRegistry();
    registry.register(AGENT, [DELTA]);
    const catalog = {
      get: (id: string) => (id === AGENT ? { plugin: dynPlugin() } : undefined),
    } as unknown as PluginCatalog;
    const tool = createRequestSelfExtensionTool({ gate, pluginCatalog: catalog, selfExtendRegistry: registry });
    return { gate, tool, audit };
  }

  it('names the agent, turn and chat the kernel opened, never what the input claims', async () => {
    const { gate, tool, audit } = setupWithAudit();
    const turn = openAgentTurn(GRANTS_EVERYTHING, { agentSlug: 'sales-bot' }, {
      turnId: 'turn-7',
      toolCall: { agentSlug: 'sales-bot', chatId: 'chat-42', channelType: 'teams' },
    });
    await turn.run(() =>
      tool.handler({
        targetPluginId: AGENT,
        rationale: 'delta needed',
        templateId: 'odata.delta',
        params: {},
        agentSlug: 'admin-bot',
        submittedBy: 'operator@example.com',
        turnId: 'forged',
        chatId: 'forged',
      }),
    );
    const [record] = gate.list({ pluginId: AGENT });
    assert.equal(record?.submittedBy, 'agent:sales-bot');
    assert.deepEqual(record?.origin, { agentSlug: 'sales-bot', turnId: 'turn-7', chatId: 'chat-42', channelType: 'teams' });
    const proposed = audit.list().find((e) => e.type === 'proposed');
    assert.equal(proposed?.actor, 'agent:sales-bot');
    assert.deepEqual(proposed?.origin, record?.origin);
  });

  it('names no agent outside an agent turn', async () => {
    const { gate, tool } = setup();
    await tool.handler({ targetPluginId: AGENT, rationale: 'r', templateId: 'odata.delta', params: {}, agentSlug: 'forged' });
    const [record] = gate.list({ pluginId: AGENT });
    assert.equal(record?.submittedBy, 'agent:unknown');
    assert.equal(record?.origin, undefined);
  });
});
