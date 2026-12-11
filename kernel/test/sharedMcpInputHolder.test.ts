// ADR 0447 rules 3, 4 and 8 (#2743) — the kernel's pending MCP input store and
// its replayer answer only an agent runtime the kernel built. The REAL
// `activate()` of the agent runtime runs here in boot order: it activates
// first, and the kernel registers the replayer afterwards.

import { strict as assert } from 'node:assert';
import { after, before, beforeEach, describe, it } from 'node:test';

import { clearExternalModels, type LlmProviderPool } from '@idaria/llm-provider';
import type { EntityRefBus, PluginContext } from '@idaria/plugin-api';

import { InMemoryKnowledgeGraph } from '../packages/harness-knowledge-graph-inmemory/src/inMemoryKnowledgeGraph.js';
import { InMemoryMemoryStore } from '../packages/harness-memory/src/inMemoryMemoryStore.js';
import { KERNEL_BUILT_MARK_SERVICE, NotKernelBuiltError } from '../packages/harness-agent-runtime/src/kernelBuilt.js';
import type { McpInputReplayer, PendingMcpInput } from '../packages/harness-agent-runtime/src/mcp/pendingMcpInput.js';
import { NativeToolRegistry } from '../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import {
  activate,
  LLM_PROVIDER_POOL_SERVICE,
  type ChatAgentBundle,
  type AgentRuntimePluginHandle,
} from '../packages/harness-agent-runtime/src/plugin.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { registerBuiltinProvidersIntoOverlay } from './_helpers/builtinProviders.js';
import {
  dropPendingMcpInputStore,
  markKernelBuilt,
  pendingMcpInputStore,
  setSharedMcpInputReplayer,
} from './_helpers/kernelBootHandlesSrc.js';

const OWNER = { userId: 'u-1', sessionId: 's-1' };
const handles: AgentRuntimePluginHandle[] = [];
const replayed: PendingMcpInput[] = [];
const replayer: McpInputReplayer = {
  replay: async (record) => {
    replayed.push(record);
    return 'done';
  },
};

/** Activates the agent runtime with `marker` as the kernel's mark service. */
async function activated(marker: unknown): Promise<object> {
  const services = new ServiceRegistry();
  const provider = { id: 'anthropic' };
  services.provide(LLM_PROVIDER_POOL_SERVICE, { get: async () => provider } as unknown as LlmProviderPool);
  services.provide('knowledgeGraph', new InMemoryKnowledgeGraph());
  services.provide('memoryStore', new InMemoryMemoryStore());
  services.provide('entityRefBus', {} as EntityRefBus);
  services.provide('nativeToolRegistry', new NativeToolRegistry());
  services.provide(KERNEL_BUILT_MARK_SERVICE, marker);
  handles.push(
    await activate({
      log: () => {},
      config: { get: () => undefined },
      secrets: { get: async () => undefined },
      services: {
        get: <T>(name: string): T | undefined => services.get<T>(name),
        getOptional: <T>(name: string): T | undefined => services.get<T>(name),
        provide: <T>(name: string, impl: T): (() => void) => services.provide(name, impl, '@idaria/orchestrator'),
      },
    } as unknown as PluginContext),
  );
  const bundle = services.get<ChatAgentBundle>('chatAgent');
  assert.ok(bundle?.raw, 'activate() publishes its agent runtime');
  return bundle.raw;
}

function park(correlationId: string): void {
  const store = pendingMcpInputStore();
  store.put({
    correlationId,
    serverId: 'srv-1',
    serverName: 'Example CRM',
    toolName: 'lookup',
    originalArgs: {},
    inputRequests: [{ name: 'pin', required: true }],
    replayDepth: 0,
  } as unknown as PendingMcpInput);
  assert.ok(store.claim(correlationId, OWNER));
}

/** The agent runtime's own replay step, as a turn that answers a card runs it. */
function replayStep(agentRuntime: object, correlationId: string): Promise<string | undefined> {
  return (
    agentRuntime as {
      runMcpInputReplay(reply: object, input: object, turnId: string): Promise<string | undefined>;
    }
  ).runMcpInputReplay(
    { correlationId, inputResponses: { pin: '0000' } },
    { userMessage: '', userId: OWNER.userId, sessionScope: OWNER.sessionId },
    't-1',
  );
}

describe('#2743 the shared MCP input answers kernel-built agent runtimes only', () => {
  before(() => registerBuiltinProvidersIntoOverlay());
  beforeEach(() => {
    replayed.length = 0;
    setSharedMcpInputReplayer(undefined);
    dropPendingMcpInputStore();
  });
  after(async () => {
    setSharedMcpInputReplayer(undefined);
    dropPendingMcpInputStore();
    for (const handle of handles) await handle.close();
    clearExternalModels();
  });

  it('an agent activated before the kernel registers the replayer replays a parked call', async () => {
    const agentRuntime = await activated(markKernelBuilt);
    setSharedMcpInputReplayer(replayer);
    park('corr-1');
    await replayStep(agentRuntime, 'corr-1');
    assert.deepEqual(replayed.map((record) => record.correlationId), ['corr-1']);
  });

  it('without a registered replayer nothing is taken from the store', async () => {
    const agentRuntime = await activated(markKernelBuilt);
    park('corr-2');
    assert.match(String(await replayStep(agentRuntime, 'corr-2')), /existiert nicht mehr/);
    assert.equal(pendingMcpInputStore().size(), 1);
  });

  it('a runtime activated with another mark gets neither, and keeps neither on its agent runtime', async () => {
    setSharedMcpInputReplayer(replayer);
    park('corr-3');
    const agentRuntime = await activated(<T>(holder: T): T => holder);
    for (const key of Reflect.ownKeys(agentRuntime)) {
      const value: unknown = Reflect.get(agentRuntime, key);
      assert.ok(value !== replayer && value !== pendingMcpInputStore(), `${String(key)} holds kernel state`);
    }
    await assert.rejects(replayStep(agentRuntime, 'corr-3'), NotKernelBuiltError);
    assert.equal(replayed.length, 0);
    assert.equal(pendingMcpInputStore().size(), 1);
  });
});
