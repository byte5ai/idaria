import { test } from 'node:test';
import assert from 'node:assert/strict';

import Anthropic from '@anthropic-ai/sdk';
import { InMemoryNudgeRegistry } from '@idaria/plugin-api';
import type { EntityRefBus, KnowledgeGraph, MemoryStore } from '@idaria/plugin-api';

import type { AgentRuntimeDeps } from '../packages/harness-agent-runtime/src/buildAgentRuntime.js';
import { NativeToolRegistry } from '../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import type { AgentRow } from '../packages/harness-agent-runtime/src/registry/configStore.js';
import { buildForAgent } from '../packages/harness-agent-runtime/src/registry/applyDiff.js';
import {
  BASE_MODULE_TOOL_NAMES,
  classifiedKernelToolNames,
  isKernelCapabilityGrantId,
  isKernelToolGranted,
  kernelCapabilityGrantId,
} from '../packages/harness-agent-runtime/src/kernelCapabilities.js';
import { MEMORY_TOOL_NAME } from '../packages/harness-agent-runtime/src/registry/helperMemoryTool.js';
import { KNOWLEDGE_GRAPH_TOOL_NAME } from '../packages/harness-agent-runtime/src/knowledgeGraphTool.js';
import { QUERY_DATASET_TOOL_NAME } from '../packages/harness-agent-runtime/src/tools/queryDatasetTool.js';
import { CHAT_PARTICIPANTS_TOOL_NAME } from '../packages/harness-agent-runtime/src/tools/chatParticipantsTool.js';
import { CLARIFYING_QUESTION_TOOL_NAME } from '../packages/harness-agent-runtime/src/tools/clarifyingQuestionTool.js';
import { SUGGEST_FOLLOW_UPS_TOOL_NAME } from '../packages/harness-agent-runtime/src/tools/suggestFollowUpsTool.js';
import { READ_ATTACHMENT_TOOL_NAME } from '../packages/harness-agent-runtime/src/tools/readAttachmentTool.js';
import { CONSULT_TOOL_NAME } from '../packages/harness-agent-runtime/src/consultation/consultTool.js';
import { EXECUTE_TOOL_NAME } from '../packages/harness-agent-runtime/src/tools/executeTool.js';
import { PUBLISH_TOOL_NAME } from '../packages/harness-agent-runtime/src/tools/publishTool.js';
import { PUBLISH_ROLLBACK_TOOL_NAME } from '../packages/harness-agent-runtime/src/tools/publishRollbackTool.js';
import {
  EDIT_PROCESS_TOOL_NAME,
  QUERY_PROCESSES_TOOL_NAME,
  RUN_STORED_PROCESS_TOOL_NAME,
  WRITE_PROCESS_TOOL_NAME,
} from '../packages/harness-agent-runtime/src/tools/processMemoryTool.js';
import { TRANSCRIBE_RECORDING_TOOL_NAME } from '../packages/harness-agent-runtime/src/tools/transcribeRecordingTool.js';
import { FIND_FREE_SLOTS_TOOL_NAME } from '../packages/harness-agent-runtime/src/tools/findFreeSlotsTool.js';
import { BOOK_MEETING_TOOL_NAME } from '../packages/harness-agent-runtime/src/tools/bookMeetingTool.js';
import { MANAGE_ROUTINE_TOOL_NAME } from '../src/plugins/routines/manageRoutineTool.js';
import { TRIGGER_TOOL_NAMES } from '../src/triggers/triggerTools.js';
import { DELIVER_DATA_TOOL_NAME } from '../src/triggers/deliverDataTool.js';
import {
  CREDENTIAL_ASK_TOOL_NAME,
  CREDENTIAL_REQUEST_TOOL_NAME,
} from '../src/credentials/credentialBrokerTools.js';
import { REQUEST_SELF_EXTENSION_TOOL } from '../src/plugins/selfExtension/requestSelfExtensionTool.js';
import { requireBroadReachConfirmation } from '../src/agents/broadReachGate.js';
import { DEFAULT_AGENT_BASE_ONLY, grantsAddedBy } from '../src/agents/defaultAgentBaseOnly.js';

/**
 * ADR-0366 — the instance default agent holds the base modules only; every
 * kernel tool beyond them is a capability an agent holds through a grant.
 */

// Every tool the kernel registers without an owning plugin. A new one must be
// added here AND classified in `kernelCapabilities.ts`, or it is refused for
// every agent with a grant set.
const KERNEL_REGISTERED_TOOLS = [
  MEMORY_TOOL_NAME,
  KNOWLEDGE_GRAPH_TOOL_NAME,
  QUERY_DATASET_TOOL_NAME,
  CHAT_PARTICIPANTS_TOOL_NAME,
  CLARIFYING_QUESTION_TOOL_NAME,
  SUGGEST_FOLLOW_UPS_TOOL_NAME,
  READ_ATTACHMENT_TOOL_NAME,
  CONSULT_TOOL_NAME,
  EXECUTE_TOOL_NAME,
  PUBLISH_TOOL_NAME,
  PUBLISH_ROLLBACK_TOOL_NAME,
  WRITE_PROCESS_TOOL_NAME,
  EDIT_PROCESS_TOOL_NAME,
  QUERY_PROCESSES_TOOL_NAME,
  RUN_STORED_PROCESS_TOOL_NAME,
  TRANSCRIBE_RECORDING_TOOL_NAME,
  FIND_FREE_SLOTS_TOOL_NAME,
  BOOK_MEETING_TOOL_NAME,
  MANAGE_ROUTINE_TOOL_NAME,
  ...TRIGGER_TOOL_NAMES,
  DELIVER_DATA_TOOL_NAME,
  CREDENTIAL_REQUEST_TOOL_NAME,
  CREDENTIAL_ASK_TOOL_NAME,
  REQUEST_SELF_EXTENSION_TOOL,
];

test('every kernel-registered tool is a base module, a capability or self-gated', () => {
  const classified = classifiedKernelToolNames();
  const missing = KERNEL_REGISTERED_TOOLS.filter((name) => !classified.has(name));
  assert.deepEqual(missing, []);
  const unknown = [...classified].filter((name) => !KERNEL_REGISTERED_TOOLS.includes(name));
  assert.deepEqual(unknown, [], 'a classified name no kernel tool uses is a typo');
});

test('the base modules reach nothing outside the instance', () => {
  for (const name of [EXECUTE_TOOL_NAME, PUBLISH_TOOL_NAME, MANAGE_ROUTINE_TOOL_NAME, BOOK_MEETING_TOOL_NAME]) {
    assert.equal(BASE_MODULE_TOOL_NAMES.has(name), false, name);
  }
});

test('the kernel tool grant matrix', () => {
  const none = new Set<string>();
  const sandbox = new Set([kernelCapabilityGrantId('sandbox')]);
  const at = (name: string, grantedIds: ReadonlySet<string> | undefined, baseModulesOnly = false): boolean =>
    isKernelToolGranted(name, { grantedIds, baseModulesOnly });

  assert.equal(at(MEMORY_TOOL_NAME, none), true, 'a base module needs no grant');
  assert.equal(at(MEMORY_TOOL_NAME, none, true), true, 'the instance default holds the base modules');
  assert.equal(at(EXECUTE_TOOL_NAME, none), false, 'a capability needs its grant');
  assert.equal(at(EXECUTE_TOOL_NAME, sandbox), true);
  assert.equal(at(EXECUTE_TOOL_NAME, sandbox, true), false, 'base only beats a grant row');
  assert.equal(at(CREDENTIAL_REQUEST_TOOL_NAME, none), true, 'self-gated: its own grant model decides');
  assert.equal(at(CREDENTIAL_REQUEST_TOOL_NAME, none, true), false);
  assert.equal(at('some_new_kernel_tool', none), false, 'unclassified fails closed');
  // #2774 — no grant set holds no capability and no unclassified tool.
  assert.equal(at(EXECUTE_TOOL_NAME, undefined), false, 'no grant set: a capability stays refused');
  assert.equal(at('some_new_kernel_tool', undefined), false, 'no grant set: unclassified fails closed');
  assert.equal(at(MEMORY_TOOL_NAME, undefined), true, 'no grant set: a base module needs none');
  assert.equal(at(CREDENTIAL_REQUEST_TOOL_NAME, undefined), true, 'no grant set: self-gated decides itself');
});

test('kernel capability grant ids', () => {
  assert.equal(kernelCapabilityGrantId('calendar'), 'kernel:calendar');
  assert.equal(isKernelCapabilityGrantId('kernel:calendar'), true);
  assert.equal(isKernelCapabilityGrantId('kernel:nope'), false);
  assert.equal(isKernelCapabilityGrantId('@idaria/integration-odoo'), false);
});

// --- the agent runtime ---------------------------------------------------

const ODOO_PLUGIN = '@idaria/integration-odoo';
const ODOO_TOOL = 'odoo_version';
const RUNTIME = { model: 'm', maxTokens: 100, maxToolIterations: 4 };

let rowSeq = 0;
function agentRow(slug: string): AgentRow {
  rowSeq += 1;
  return {
    id: `00000000-0000-0000-0000-${rowSeq.toString().padStart(12, '0')}`,
    slug,
    name: slug,
    description: null,
    privacyProfile: 'default',
    status: 'enabled',
    createdAt: new Date(0),
    updatedAt: new Date(0),
  } as AgentRow;
}

function setup(): { ran: string[]; deps: AgentRuntimeDeps } {
  const registry = new NativeToolRegistry();
  const ran: string[] = [];
  const tool = (name: string, agentId?: string): void => {
    registry.register(name, {
      spec: { name, description: name, input_schema: { type: 'object', properties: {} } },
      handler: async () => {
        ran.push(name);
        return `${name}: ok`;
      },
      ...(agentId ? { agentId } : {}),
    });
  };
  tool(ODOO_TOOL, ODOO_PLUGIN);
  tool(EXECUTE_TOOL_NAME);
  tool(DELIVER_DATA_TOOL_NAME);
  const deps = {
    client: new Anthropic({ apiKey: 'test-key' }),
    knowledgeGraph: {} as KnowledgeGraph,
    memoryStore: {} as MemoryStore,
    entityRefBus: {} as EntityRefBus,
    nativeToolRegistry: registry,
    nudgeRegistry: new InMemoryNudgeRegistry(),
    responseGuard: () => undefined,
    privacyShield: () => undefined,
    assistantIdentity: 'You are the platform assistant.',
  } as unknown as AgentRuntimeDeps;
  return { ran, deps };
}

interface AgentRuntimeProbe {
  dispatchTool(n: string, i: unknown, o?: unknown, m?: unknown): Promise<string>;
  offeredToolNames(): ReadonlySet<string>;
}

function probe(built: ReturnType<typeof buildForAgent>): AgentRuntimeProbe {
  return built.agentRuntime as unknown as AgentRuntimeProbe;
}

test('a standard agent holds a kernel capability only through its grant', async () => {
  const { ran, deps } = setup();
  const plain = probe(buildForAgent(agentRow('plain'), deps, RUNTIME, undefined, []));
  const granted = probe(
    buildForAgent(agentRow('dev'), deps, RUNTIME, undefined, [kernelCapabilityGrantId('sandbox')]),
  );

  assert.equal(plain.offeredToolNames().has(EXECUTE_TOOL_NAME), false);
  assert.match(await plain.dispatchTool(EXECUTE_TOOL_NAME, {}, undefined, undefined), /not available to this agent/);
  assert.deepEqual(ran, []);

  assert.equal(granted.offeredToolNames().has(EXECUTE_TOOL_NAME), true);
  assert.equal(await granted.dispatchTool(EXECUTE_TOOL_NAME, {}, undefined, undefined), 'execute: ok');
  assert.equal(plain.offeredToolNames().has(DELIVER_DATA_TOOL_NAME), true, 'a base module needs no grant');
});

test('the instance default holds the base modules only, decided live', async () => {
  const { ran, deps } = setup();
  let defaultSlug: string | undefined = 'empfang';
  const runtime = { ...RUNTIME, isInstanceDefault: (slug: string) => slug === defaultSlug };
  const orch = probe(
    buildForAgent(agentRow('empfang'), deps, runtime, undefined, [
      ODOO_PLUGIN,
      kernelCapabilityGrantId('sandbox'),
    ]),
  );

  const offered = orch.offeredToolNames();
  assert.equal(offered.has(ODOO_TOOL), false, 'a granted plugin is not built on the default');
  assert.equal(offered.has(EXECUTE_TOOL_NAME), false, 'nor a granted kernel capability');
  assert.equal(offered.has(DELIVER_DATA_TOOL_NAME), true, 'the base modules stay');
  assert.match(await orch.dispatchTool(ODOO_TOOL, {}, undefined, undefined), /not available to this agent/);
  assert.match(await orch.dispatchTool(EXECUTE_TOOL_NAME, {}, undefined, undefined), /not available to this agent/);
  assert.deepEqual(ran, []);

  // Another agent becomes the default: the grants count again without a rebuild.
  defaultSlug = 'jemand-anders';
  assert.equal(await orch.dispatchTool(ODOO_TOOL, {}, undefined, undefined), `${ODOO_TOOL}: ok`);
  assert.equal(await orch.dispatchTool(EXECUTE_TOOL_NAME, {}, undefined, undefined), 'execute: ok');
});

test('the registry-less legacy build holds the base modules only', async () => {
  const { ran, deps } = setup();
  const legacy = probe(buildForAgent(agentRow('default'), deps, { ...RUNTIME, baseModulesOnly: true }));
  assert.equal(legacy.offeredToolNames().has(ODOO_TOOL), false);
  assert.equal(legacy.offeredToolNames().has(EXECUTE_TOOL_NAME), false);
  assert.equal(legacy.offeredToolNames().has(DELIVER_DATA_TOOL_NAME), true);
  assert.match(await legacy.dispatchTool(ODOO_TOOL, {}, undefined, undefined), /not available to this agent/);
  assert.deepEqual(ran, []);
});

test('an ownerless domain tool (MCP grant, helper) keeps the domain rule on the CLI and public-MCP path', () => {
  const { deps } = setup();
  let defaultSlug: string | undefined;
  const runtime = { ...RUNTIME, isInstanceDefault: (slug: string) => slug === defaultSlug };
  const built = buildForAgent(agentRow('vertrieb'), deps, runtime, undefined, []);
  const orch = built.agentRuntime as unknown as {
    registerDomainTool(t: unknown): void;
    isToolGranted(name: string, pluginId: string | undefined, scope?: string): boolean;
  };
  orch.registerDomainTool({
    name: 'crm_find_customer',
    spec: { name: 'crm_find_customer', description: 'CRM', input_schema: { type: 'object', properties: {} } },
    domain: 'mcp.crm',
    mcpServerId: 'srv-crm',
    handle: () => Promise.resolve('{}'),
  });
  // `ToolDispatchService` asks `isToolGranted(name, domainTool.agentId)`.
  assert.equal(orch.isToolGranted('crm_find_customer', undefined), true, 'a named agent keeps its MCP grant');
  defaultSlug = 'vertrieb';
  assert.equal(orch.isToolGranted('crm_find_customer', undefined), false, 'the instance default does not');
});

// --- the write side -----------------------------------------------------

const ACTOR = { id: 'u1', email: 'op@example.test' };

test('a grant to the instance default is refused, a revoke passes', async () => {
  const refused = await requireBroadReachConfirmation({
    sources: {},
    agent: { id: 'a1', slug: 'empfang' },
    change: 'grant',
    currentPlugins: [],
    proposed: { plugins: [{ pluginId: ODOO_PLUGIN, enabled: true }] },
    confirmed: true,
    actor: ACTOR,
    instanceDefault: true,
  });
  assert.equal(refused.ok, false);
  if (!refused.ok) {
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, DEFAULT_AGENT_BASE_ONLY);
  }

  const revoke = await requireBroadReachConfirmation({
    sources: {},
    agent: { id: 'a1', slug: 'empfang' },
    change: 'grant',
    currentPlugins: [
      { pluginId: ODOO_PLUGIN, enabled: true },
      { pluginId: 'kernel:sandbox', enabled: true },
    ],
    proposed: { plugins: [{ pluginId: ODOO_PLUGIN, enabled: true }] },
    confirmed: false,
    actor: ACTOR,
    instanceDefault: true,
  });
  assert.equal(revoke.ok, true, 'taking a grant away from an upgraded default stays possible');
});

test('an agent with grants cannot become the instance default; a per-user default can', async () => {
  const input = {
    sources: {},
    agent: { id: 'a2', slug: 'vertrieb' },
    change: 'default_agent' as const,
    currentPlugins: [{ pluginId: ODOO_PLUGIN, enabled: true }],
    confirmed: true,
    actor: ACTOR,
  };
  const instance = await requireBroadReachConfirmation({ ...input, instanceDefault: true });
  assert.equal(instance.ok, false);
  if (!instance.ok) assert.equal(instance.body.error, DEFAULT_AGENT_BASE_ONLY);

  const perUser = await requireBroadReachConfirmation({ ...input, instanceDefault: false });
  assert.equal(perUser.ok, true);

  const empty = await requireBroadReachConfirmation({
    ...input,
    currentPlugins: [{ pluginId: ODOO_PLUGIN, enabled: false }],
    instanceDefault: true,
  });
  assert.equal(empty.ok, true, 'a disabled row grants nothing');
});

test('grantsAddedBy names only what a change adds', () => {
  assert.deepEqual(
    grantsAddedBy([{ pluginId: 'a', enabled: true }], {
      plugins: [
        { pluginId: 'a', enabled: true },
        { pluginId: 'b', enabled: true },
        { pluginId: 'c', enabled: false },
      ],
      addMcpToolGrants: [{ mcpServerId: 's1', toolName: 't' }],
    }),
    ['plugin:b', 'mcp:s1/t'],
  );
});
