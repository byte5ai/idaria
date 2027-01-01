/**
 * A routine run has nobody present and no channel that installs a roster.
 * Only a chat one person reads can therefore be the room of a run: a routine
 * created in a group chat keeps running without an origin, as its owner
 * alone, and keeps its tools with the audience floor on. With the group chat
 * as its origin the run would be a shared room whose readers nobody can name,
 * and the floor would refuse every tool call.
 *
 * Real `ManageRoutineTool`, real `RoutineRunner`, real `AgentRuntime` with
 * the audience floor installed; scripted model, in-memory store and sender.
 */
import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { InMemoryGrantStore, type ChatTurnInput, type SemanticAnswer, type TurnOrigin } from '@idaria/channel-sdk';
import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';
import type { LlmProvider, LlmRequest, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import {
  MemberBaselineGrantStore,
  NativeToolRegistry,
  isOneReaderChat,
  type AgentTurnIdentity,
} from '@idaria/orchestrator';

import { ManageRoutineTool, type ManageRoutineContext } from '../src/plugins/routines/manageRoutineTool.js';
import { InMemoryProactiveSenderRegistry } from '../src/plugins/routines/proactiveSender.js';
import {
  RoutineRunner,
  routineOrigin,
  type AgentRuntimeLike,
  type JobSchedulerLike,
  type RoutineActorScope,
} from '../src/plugins/routines/routineRunner.js';
import type { RoutineRunsStore } from '../src/plugins/routines/routineRunsStore.js';
import type { CreateRoutineInput, Routine, RoutineStore } from '../src/plugins/routines/routineStore.js';

import { GRANTS_EVERYTHING } from './_helpers/kernelAgentTurn.js';
import { openAgentTurn } from './_helpers/kernelBootHandles.js';
import { AgentRuntime } from './_helpers/kernelBuiltHolders.js';

const TG_USER = 'telegram:4711';
const DM: TurnOrigin = {
  channelType: 'telegram',
  scope: { kind: 'personal', userId: '4711' },
  chatType: 'direct',
  channelChatId: '4711',
};
const GROUP: TurnOrigin = {
  channelType: 'telegram',
  scope: { kind: 'chat', chatId: '-100', channelId: 'tg' },
  chatType: 'group',
  channelChatId: '-100',
};
const TOOL = 'jira_open_tickets';
const SCOPE: RoutineActorScope = { kind: 'channel-user', tenant: 't', userId: TG_USER };
const CREATE = { action: 'create', name: 'tickets', cron: '0 9 * * *', prompt: 'Poste die offenen Jira-Tickets' };

const ctxIn = (origin: TurnOrigin): ManageRoutineContext => ({
  tenant: 't',
  userId: TG_USER,
  channel: 'telegram',
  chatRef: { kind: 'channel', channelId: 'tg', chatId: origin.channelChatId },
});

/** A store that keeps what `create` was handed, the chat origin included. */
class KeepingStore {
  readonly rows = new Map<string, Routine>();
  private seq = 1;

  async create(input: CreateRoutineInput): Promise<Routine> {
    const now = new Date('2026-12-18T08:00:00Z');
    const id = `00000000-0000-4000-8000-${String(this.seq++).padStart(12, '0')}`;
    const row: Routine = {
      id,
      tenant: input.tenant,
      userId: input.userId,
      name: input.name,
      cron: input.cron,
      prompt: input.prompt,
      channel: input.channel,
      chatRef: input.chatRef,
      status: 'active',
      timeoutMs: 600_000,
      createdAt: now,
      updatedAt: now,
      lastRunAt: null,
      lastRunStatus: null,
      lastRunError: null,
      outputTemplate: null,
      chatOrigin: input.chatOrigin ?? null,
    };
    this.rows.set(id, row);
    return row;
  }
  async get(id: string): Promise<Routine | null> {
    return this.rows.get(id) ?? null;
  }
  async getByName(): Promise<Routine | null> {
    return null;
  }
  async countActiveForUser(): Promise<number> {
    return 0;
  }
  async listAllActive(): Promise<Routine[]> {
    return [...this.rows.values()];
  }
  async recordRun(): Promise<void> {}
}

const scheduler: JobSchedulerLike = {
  register: () => () => {},
  stopForPlugin: () => {},
  list: () => [],
} as unknown as JobSchedulerLike;

const usage = { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };

/** The model calls the tool once, then answers. */
function scripted(): { provider: LlmProvider; requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  const responses: LlmResponse[] = [
    {
      content: [{ type: 'tool_call', id: 'call-1', name: TOOL, input: {} }],
      finishReason: 'tool_calls',
      providerFinishReason: 'tool_use',
      model: 'test',
      usage,
    },
    {
      content: [{ type: 'text', text: 'Offen: IDA-1, IDA-2.' }],
      finishReason: 'stop',
      providerFinishReason: 'end_turn',
      model: 'test',
      usage,
    },
  ];
  const provider = {
    id: 'anthropic',
    capabilities: { tools: true, vision: true, streaming: true, promptCaching: true, forcedToolChoice: true, parallelToolCalls: true },
    complete: async (request: LlmRequest) => {
      requests.push(request);
      return responses[Math.min(requests.length - 1, responses.length - 1)]!;
    },
    stream: (): AsyncIterable<LlmStreamEvent> => {
      throw new Error('stream() not scripted');
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
  return { provider, requests };
}

function harness() {
  const store = new KeepingStore();
  const model = scripted();
  const registry = new NativeToolRegistry();
  let toolRuns = 0;
  registry.register(TOOL, {
    agentId: '@test/tools',
    handler: async () => {
      toolRuns += 1;
      return 'IDA-1, IDA-2';
    },
    spec: {
      name: TOOL,
      description: 'lists the open tickets',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    } as never,
  });
  const origins: Array<TurnOrigin | undefined> = [];
  const runtime = new AgentRuntime({
    provider: model.provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 3,
    domainTools: [],
    nativeToolRegistry: registry,
    knowledgeGraph: new InMemoryKnowledgeGraph(),
    // The audience floor, as a default configuration installs it.
    audienceGrants: new MemberBaselineGrantStore(new InMemoryGrantStore()),
  });
  const agentRuntime = {
    runTurn: (input: ChatTurnInput) => {
      origins.push(input.origin);
      assert.equal(input.unattended, true, 'a routine run is unattended');
      return runtime.runTurn(input);
    },
  } as unknown as AgentRuntimeLike;
  const sent: SemanticAnswer[] = [];
  const senderRegistry = new InMemoryProactiveSenderRegistry();
  senderRegistry.register({
    channel: 'telegram',
    async send(opts: { message: SemanticAnswer }) {
      sent.push(opts.message);
    },
  } as never);
  const runs: Array<{ status: string; errorMessage?: string | null }> = [];
  const runner = new RoutineRunner({
    store: store as unknown as RoutineStore,
    runsStore: {
      async insert(run: { status: string; errorMessage?: string | null }) {
        runs.push(run);
        return null;
      },
      async listForRoutine() {
        return [];
      },
      async get() {
        return null;
      },
    } as unknown as RoutineRunsStore,
    scheduler,
    getAgentRuntime: () => agentRuntime,
    senderRegistry,
    log: () => {},
  });
  /** `manage_routine create` in a turn the kernel recorded as coming from `origin`. */
  const createIn = async (origin: TurnOrigin): Promise<Routine> => {
    const tool = new ManageRoutineTool({ runner, resolveContext: () => ctxIn(origin) });
    const identity = { agentSlug: 'mira', userId: TG_USER, chatOrigin: origin } as AgentTurnIdentity;
    const result = await openAgentTurn(GRANTS_EVERYTHING, identity).run(() => tool.handle(CREATE));
    assert.doesNotMatch(result, /^Error/);
    const [routine] = [...store.rows.values()];
    assert.ok(routine, 'the routine was created');
    return routine;
  };
  const toolResults = (): string => JSON.stringify(model.requests[1]?.messages ?? []);
  return { store, runner, createIn, origins, sent, runs, toolRuns: () => toolRuns, toolResults };
}

describe('which chat can be the room of a routine run', () => {
  it('a personal scope the channel does not call a group', () => {
    assert.equal(isOneReaderChat(DM), true);
    assert.equal(isOneReaderChat({ scope: { kind: 'personal', userId: '4711' } }), true);
    assert.equal(isOneReaderChat(GROUP), false);
    assert.equal(isOneReaderChat({ scope: { kind: 'chat', chatId: '4711' }, chatType: 'direct' }), false);
    assert.equal(isOneReaderChat({ scope: { kind: 'personal', userId: '4711' }, chatType: 'group' }), false);
    assert.equal(isOneReaderChat({ scope: { kind: 'group', groupRef: 'g' } }), false);
    assert.equal(isOneReaderChat({ scope: { kind: 'org', orgId: 'o' } }), false);
  });

  it('a stored chat more than one person reads is not a run’s origin', () => {
    assert.deepEqual(routineOrigin({ channel: 'telegram', userId: TG_USER, chatOrigin: GROUP }), {});
    assert.deepEqual(routineOrigin({ channel: 'telegram', userId: TG_USER, chatOrigin: DM }), { origin: DM });
  });
});

describe('a routine run with the audience floor on', () => {
  beforeEach(() => {
    mock.method(console, 'warn', () => undefined);
    mock.method(console, 'log', () => undefined);
    mock.method(console, 'error', () => undefined);
  });
  afterEach(() => {
    mock.restoreAll();
  });

  it('a routine created in a group chat stores no chat and keeps using its tools', async () => {
    const h = harness();
    const routine = await h.createIn(GROUP);
    assert.equal(routine.chatOrigin, null, 'a group chat is not kept as the run’s room');

    await h.runner.triggerRoutineNow(routine.id, SCOPE);
    assert.deepEqual(h.origins, [undefined], 'the run has no origin: its owner alone reads it');
    assert.equal(h.toolRuns(), 1, 'the tool ran');
    assert.doesNotMatch(h.toolResults(), /audience unknown|refused for this chat/);
    assert.equal(h.runs[0]?.status, 'ok');
    assert.match(h.sent[0]?.text ?? '', /IDA-1/);
  });

  it('a group chat on a stored row is not applied either', async () => {
    const h = harness();
    const routine = await h.createIn(DM);
    h.store.rows.set(routine.id, { ...routine, chatOrigin: GROUP });

    await h.runner.triggerRoutineNow(routine.id, SCOPE);
    assert.deepEqual(h.origins, [undefined]);
    assert.equal(h.toolRuns(), 1, 'the tool ran');
    assert.equal(h.runs[0]?.status, 'ok');
  });

  it('a routine created in a one-to-one chat runs in that chat and uses its tools', async () => {
    const h = harness();
    const routine = await h.createIn(DM);
    assert.deepEqual(routine.chatOrigin, DM);

    await h.runner.triggerRoutineNow(routine.id, SCOPE);
    assert.deepEqual(h.origins, [DM]);
    assert.equal(h.toolRuns(), 1, 'the tool ran');
    assert.doesNotMatch(h.toolResults(), /audience unknown|refused for this chat/);
    assert.equal(h.runs[0]?.status, 'ok');
  });
});
