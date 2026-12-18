/**
 * A result that passes the Privacy Shield raw (administrator bypass) labels
 * its turn `classification:personal` only when it counts as personal data: the
 * tool declares personal fields, or it belongs to an MCP server and cannot
 * declare any. A bypassed web search returns public hits and adds no
 * classification label, so the chat keeps every egress it had. A refused tool
 * call says in the log which classification the target did not accept.
 */

import { strict as assert } from 'node:assert';
import { afterEach, describe, it, mock } from 'node:test';

import type { LlmProvider, LlmRequest, LlmResponse } from '@idaria/llm-provider';
import { NativeToolRegistry, type DiscretionPort, type LabelSet } from '@idaria/orchestrator';
import type { PrivacyShieldService, ToolPIIField } from '@idaria/plugin-api';

import { bypassedResultIsPersonal, noteBypassedResult } from '../../packages/harness-agent-runtime/src/bypassedResult.js';
import { readersOf, unionLabels, type DiscretionLabel } from '../../packages/harness-agent-runtime/src/discretion/labels.js';
import type { DiscretionPort as SourceDiscretionPort } from '../../packages/harness-agent-runtime/src/discretion/port.js';
import { guardIntegrationEgress, labelToolRead } from '../../packages/harness-agent-runtime/src/discretion/toolFlow.js';
import { createDiscretionTurnState } from '../../packages/harness-agent-runtime/src/discretion/turnLabels.js';
import { createPrivacyBypassResolver } from '../../packages/harness-agent-runtime/src/privacyBypassResolver.js';
import { createPrivacyTurnHandle, type PrivacyTurnHandle } from '../../packages/harness-agent-runtime/src/privacyHandle.js';
import { turnContext } from '../../packages/harness-agent-runtime/src/turnContext.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHolders.js';
import { countingService } from '../_helpers/privacyEgressHarness.js';
import { text, toolCalls } from '../_helpers/replayTurnFixture.js';

const WEB_SEARCH = '@idaria/plugin-web-search';
const HR = '@idaria/odoo-hr';
const CRM = '@acme/crm';
const PII: readonly ToolPIIField[] = [{ path: '[].name', idPath: '[].id', type: 'PERSON' }];

const service = { recordBypassedTool: async () => undefined } as unknown as PrivacyShieldService;

function handle(): PrivacyTurnHandle {
  return createPrivacyTurnHandle({
    service,
    sessionId: 's',
    turnId: 't',
    resolveBypass: (name) => (name === 'web_search' ? { pluginId: WEB_SEARCH } : undefined),
  });
}

const port: SourceDiscretionPort = {
  declarationOf: async () => undefined,
  labelsOf: async () => new Map(),
  persistLabels: async () => undefined,
  audit: () => undefined,
};

/** The labels a tool read adds to a turn that runs under `privacy`. */
async function labelsAfterRead(privacy: PrivacyTurnHandle, system: string): Promise<string[]> {
  const discretion = createDiscretionTurnState({ contextKey: 'telegram:1' });
  await turnContext.run({ turnId: 't', turnDate: '2026-12-18', discretion, privacyHandle: privacy }, () =>
    labelToolRead(port, { system, effect: 'read' }),
  );
  return discretion.labels.labels.map((l) => (l.kind === 'classification' ? `classification:${l.class}` : l.kind));
}

describe('what a bypassed result counts as', () => {
  it('a plugin tool without declared personal fields is not personal; declared fields and MCP servers are', () => {
    assert.equal(bypassedResultIsPersonal({}), false);
    assert.equal(bypassedResultIsPersonal({ mcpServer: false, piiFields: [undefined, []] }), false);
    assert.equal(bypassedResultIsPersonal({ piiFields: [undefined, PII] }), true);
    assert.equal(bypassedResultIsPersonal({ mcpServer: true }), true);
  });

  it('a bypass of an MCP server is marked as one; a plugin setting is not', () => {
    const resolve = createPrivacyBypassResolver({
      mcpBypassInForce: (name) => (name === 'mcp_tool' ? { pluginId: 'mcp:files' } : undefined),
      nativeTool: (name) =>
        name === 'web_search' ? { agentId: WEB_SEARCH, readConfig: (key) => (key === '_privacy_mode' ? 'bypass' : undefined) } : undefined,
      domainToolAgentId: () => undefined,
      isDomainTool: () => false,
      pluginConfigGet: undefined,
      helperOwner: () => undefined,
      env: {},
    });
    assert.deepEqual(resolve('mcp_tool'), { pluginId: 'mcp:files', mcpServer: true });
    assert.deepEqual(resolve('web_search'), { pluginId: WEB_SEARCH });
  });

  it('the handle reports the bypass, and personal data only when a noted result was personal', () => {
    const h = handle();
    assert.ok(h.checkBypass('web_search'));
    noteBypassedResult(h, {});
    assert.equal(h.hasBypassed?.(), true, 'the turn is still unprotected');
    assert.equal(h.hasBypassedPersonalData?.(), false);
    noteBypassedResult(h, { piiFields: [PII] });
    assert.equal(h.hasBypassedPersonalData?.(), true);
    // It never falls back within the turn.
    noteBypassedResult(h, {});
    assert.equal(h.hasBypassedPersonalData?.(), true);
  });
});

describe('the label a bypassed read adds to its turn', () => {
  it('a bypassed result without personal fields adds only the source label', async () => {
    const h = handle();
    h.checkBypass('web_search');
    noteBypassedResult(h, {});
    assert.deepEqual(await labelsAfterRead(h, WEB_SEARCH), ['source']);
  });

  it('a bypassed personal result adds classification:personal', async () => {
    const declared = handle();
    noteBypassedResult(declared, { piiFields: [PII] });
    assert.deepEqual((await labelsAfterRead(declared, HR)).sort(), ['classification:personal', 'source']);
    const mcp = handle();
    noteBypassedResult(mcp, { mcpServer: true });
    assert.deepEqual((await labelsAfterRead(mcp, 'mcp:files')).sort(), ['classification:personal', 'source']);
  });

  it('a handle that cannot tell counts every bypass as personal', async () => {
    const legacy = { hasBypassed: () => true } as unknown as PrivacyTurnHandle;
    assert.deepEqual((await labelsAfterRead(legacy, WEB_SEARCH)).sort(), ['classification:personal', 'source']);
    const quiet = { hasBypassed: () => false } as unknown as PrivacyTurnHandle;
    assert.deepEqual(await labelsAfterRead(quiet, WEB_SEARCH), ['source']);
  });
});

/** A model that calls `tool` once and then answers. */
function callingModel(tool: string): LlmProvider {
  let calls = 0;
  const complete = async (_req: LlmRequest): Promise<LlmResponse> => {
    calls += 1;
    return calls === 1 ? toolCalls([tool, { query: 'Deutschlandticket 2027' }]) : text('Erledigt.');
  };
  return {
    id: 'anthropic',
    capabilities: { tools: true, vision: true, streaming: true, promptCaching: true, forcedToolChoice: true, parallelToolCalls: true },
    complete,
    stream: () => {
      throw new Error('not streamed');
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

/** Runs one turn that calls a bypassed tool; returns the labels the written turn kept. */
async function turnLabels(tool: { name: string; agentId: string; piiFields?: readonly ToolPIIField[] }): Promise<string[]> {
  let kept: LabelSet | undefined;
  const discretion: DiscretionPort = {
    declarationOf: async () => undefined,
    labelsOf: async () => new Map(),
    persistLabels: async (kind, _id, _agent, labels) => {
      if (kind === 'turn') kept = labels;
    },
    audit: () => undefined,
  };
  const runtime = new AgentRuntime({
    provider: callingModel(tool.name),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 3,
    domainTools: [
      {
        name: tool.name,
        domain: 'test',
        agentId: tool.agentId,
        spec: { name: tool.name, description: 'a tool', input_schema: { type: 'object', properties: {}, required: [] } },
        handle: async () => JSON.stringify([{ id: 1, name: 'Jana Beispiel', title: 'Deutschlandticket ab 2027' }]),
        ...(tool.piiFields ? { piiFields: tool.piiFields } : {}),
      },
    ],
    nativeToolRegistry: new NativeToolRegistry(),
    agentId: 'mira',
    discretion,
    pluginConfigGet: (agentId: string, key: string) =>
      agentId === tool.agentId && key === '_privacy_mode' ? 'bypass' : undefined,
    privacyShield: () => countingService().service,
    sessionLogger: { log: async () => ({ turnExternalId: 'turn-new' }) },
  } as never);
  await runtime.chat({ userMessage: 'Bitte recherchieren.', sessionScope: 'web-1', userId: 'a' } as never);
  assert.ok(kept, 'the written turn kept its labels');
  return kept.labels.map((l) => (l.kind === 'classification' ? `classification:${l.class}` : l.kind));
}

describe('a bypassed tool through a real turn', () => {
  it('a bypassed web search leaves the turn without a classification label; declared fields add it', async () => {
    const search = await turnLabels({ name: 'web_search', agentId: WEB_SEARCH });
    assert.ok(search.includes('source'), 'the read is labelled with its system');
    assert.equal(search.includes('classification:personal'), false);

    const hr = await turnLabels({ name: 'query_hr_people', agentId: HR, piiFields: PII });
    assert.ok(hr.includes('classification:personal'));
  });
});

describe('a refused tool call is logged', () => {
  afterEach(() => mock.restoreAll());

  it('a refusal logs the tool, the target and the classification, never a context key', async () => {
    const warn = mock.method(console, 'warn', () => undefined);
    const recalled: DiscretionLabel = { kind: 'context', key: 'telegram:4711', readers: readersOf(['user-1']) };
    const discretion = createDiscretionTurnState({
      contextKey: 'http:personal:user-1',
      resolveReaders: async () => readersOf(['user-1']),
      initial: unionLabels([recalled, { kind: 'classification', class: 'personal' }]),
    });
    const declared: SourceDiscretionPort = {
      ...port,
      declarationOf: async () => ({
        sensitivity: 'internal',
        readership: { readers: readersOf(['user-1']), acceptsSystems: [], acceptsClassifications: [] },
      }),
    };
    const refusal = await turnContext.run({ turnId: 't', turnDate: '2026-12-18', discretion }, () =>
      guardIntegrationEgress(declared, 'crm_create_note', { system: CRM, effect: 'write' }),
    );
    assert.match(refusal ?? '', /was not called/);
    const lines = warn.mock.calls.map((c) => String(c.arguments[0]));
    assert.deepEqual(lines, [
      '[discretion] refused `crm_create_note`: target=@acme/crm reasons=classification_not_accepted labels=classification:personal',
    ]);
    assert.doesNotMatch(lines.join('\n'), /telegram|4711/);
  });

  it('an allowed call logs nothing', async () => {
    const warn = mock.method(console, 'warn', () => undefined);
    const discretion = createDiscretionTurnState({ contextKey: 'http:personal:user-1' });
    const refusal = await turnContext.run({ turnId: 't', turnDate: '2026-12-18', discretion }, () =>
      guardIntegrationEgress(port, 'crm_create_note', { system: CRM, effect: 'write' }),
    );
    assert.equal(refusal, undefined);
    assert.equal(warn.mock.calls.length, 0);
  });
});
