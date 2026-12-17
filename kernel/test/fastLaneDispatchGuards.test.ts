/**
 * TRN-9 / TRN-7 — the fast lane runs its tool outside the agent's tool loop,
 * so it never runs a tool the turn's dispatch guards would refuse: a tool the
 * audience floor refuses is dropped from what the triage may run, and the
 * turn reaches the agent, whose own dispatch refuses it as usual.
 *
 * The agent runtime and the guard come from SOURCE (one AsyncLocalStorage);
 * grant stores come through the package (see `audienceFloorDefaultOn.test.ts`).
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  InMemoryGrantStore,
  makePrincipal,
  type AudienceFloor,
  type ChatAgent,
  type ChatAgentToolDefinition,
  type ChatTurnInput,
  type Principal,
  type SemanticAnswer,
} from '@idaria/channel-sdk';
import type { ChatTriageOutcome, ChatTriageRequest } from '@idaria/fast-path';
import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';

import { currentActingAgent } from '../packages/harness-agent-runtime/src/actingAgent.js';
import { toolsRefusedByFloor } from '../packages/harness-agent-runtime/src/audienceFloorGuard.js';
import { MemberBaselineGrantStore } from '../packages/harness-agent-runtime/src/memberBaselineGrantStore.js';
import { NativeToolRegistry } from '../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import type { AgentTurnGrants } from '../packages/harness-agent-runtime/src/turnContext.js';
import { REQUEST, scriptedModel, text } from './_helpers/replayTurnFixture.js';
import { AgentRuntime, wrapChatAgentWithFastLane } from './_helpers/kernelBuiltHoldersSrc.js';

const ANNA = makePrincipal('user', 'anna') as Principal;
const MISS: ChatTriageOutcome = { kind: 'agent', reason: 'router:agent', ms: 1 };
const TURN: ChatTurnInput = { userMessage: 'Such im Web: Sommerferien Bayern 2027', sessionScope: 'http-1' };

function definition(name: string): ChatAgentToolDefinition {
  return { name, description: name, input_schema: { type: 'object' } };
}

interface Seen {
  request?: ChatTriageRequest;
  granted?: Record<string, boolean>;
  innerCalls: number;
}

function wrapped(
  seen: Seen,
  refusedTools: ((input: ChatTurnInput, names: ReadonlySet<string>) => Promise<ReadonlySet<string>>) | undefined,
  grants: AgentTurnGrants = { isToolGranted: () => true, holdsPlugin: () => true },
): ChatAgent {
  const inner = {
    chat: async (): Promise<SemanticAnswer> => {
      seen.innerCalls += 1;
      return { text: 'agent' } as SemanticAnswer;
    },
    chatStream: async function* () {},
  } as unknown as ChatAgent;
  return wrapChatAgentWithFastLane(inner, {
    fastLaneService: () => ({
      channelEnabled: () => true,
      triageChatTurn: async (request) => {
        seen.request = request;
        const acting = currentActingAgent();
        seen.granted = Object.fromEntries(
          ['web_search', 'odoo_query'].map((name) => [name, acting?.isToolGranted(name, undefined) ?? false]),
        );
        return MISS;
      },
    }),
    permittedTools: () => new Set(['web_search', 'odoo_query']),
    toolDefinitions: () => [definition('web_search'), definition('odoo_query')],
    ...(refusedTools !== undefined ? { refusedTools } : {}),
    privacyShielded: () => false,
    agentSlug: 'assistent',
    grants,
    log: () => {},
  });
}

describe('the fast lane leaves out tools the dispatch guards refuse', () => {
  it('offers the triage only the tools the guards permit, and refuses the rest at the call', async () => {
    const seen: Seen = { innerCalls: 0 };
    let asked: ReadonlySet<string> | undefined;
    await wrapped(seen, async (_input, names) => {
      asked = names;
      return new Set(['web_search']);
    }).chat(TURN);
    assert.deepEqual([...(asked ?? [])], ['web_search', 'odoo_query']);
    assert.deepEqual([...(seen.request?.permittedTools ?? [])], ['odoo_query']);
    assert.deepEqual(seen.request?.toolDefinitions?.map((d) => d.name), ['odoo_query']);
    assert.deepEqual(seen.granted, { web_search: false, odoo_query: true });
    assert.equal(seen.innerCalls, 1, 'the miss reaches the agent');
  });

  it('falls through to the agent without a triage when the guards cannot be asked', async () => {
    const seen: Seen = { innerCalls: 0 };
    await wrapped(seen, async () => {
      throw new Error('identity lookup failed');
    }).chat(TURN);
    assert.equal(seen.request, undefined, 'no triage ran');
    assert.equal(seen.innerCalls, 1);
  });

  it('changes nothing when the guards refuse nothing', async () => {
    const seen: Seen = { innerCalls: 0 };
    await wrapped(seen, async () => new Set()).chat(TURN);
    assert.deepEqual([...(seen.request?.permittedTools ?? [])], ['web_search', 'odoo_query']);
    assert.equal(seen.request?.toolDefinitions?.length, 2);
  });
});

describe('toolsRefusedByFloor', () => {
  it('refuses every tool when the audience cannot be resolved', async () => {
    const refused = await toolsRefusedByFloor(async (): Promise<AudienceFloor> => {
      throw new Error('roster down');
    }, ['web_search', 'odoo_query']);
    assert.deepEqual([...refused], ['web_search', 'odoo_query']);
  });
});

describe('AgentRuntime.toolsRefusedForTurn', () => {
  function runtime(grants: InMemoryGrantStore | undefined): AgentRuntime {
    const registry = new NativeToolRegistry();
    registry.register('web_search', {
      handler: async () => 'hits',
      spec: {
        name: 'web_search',
        description: 'searches the web',
        input_schema: { type: 'object' as const, properties: {}, required: [] },
      } as never,
    });
    return new AgentRuntime({
      provider: scriptedModel([text('done')]).provider,
      model: 'test',
      maxTokens: 1024,
      maxToolIterations: 3,
      domainTools: [],
      nativeToolRegistry: registry,
      knowledgeGraph: new InMemoryKnowledgeGraph(),
      ...(grants !== undefined ? { audienceGrants: new MemberBaselineGrantStore(grants) } : {}),
    });
  }
  const tools = new Set(['web_search']);

  it('names a tool the person is denied, as the turn\'s own dispatch would refuse it', async () => {
    const refused = await runtime(new InMemoryGrantStore().denyToPrincipal(ANNA, 'tool:web_search')).toolsRefusedForTurn(
      { ...REQUEST, userId: 'anna' },
      tools,
    );
    assert.deepEqual([...refused], ['web_search']);
  });

  it('names nothing for a person the tool is not denied to', async () => {
    const refused = await runtime(new InMemoryGrantStore()).toolsRefusedForTurn({ ...REQUEST, userId: 'anna' }, tools);
    assert.equal(refused.size, 0);
  });

  it('names nothing without an audience floor', async () => {
    const refused = await runtime(undefined).toolsRefusedForTurn({ ...REQUEST, userId: 'anna' }, tools);
    assert.equal(refused.size, 0);
  });
});
