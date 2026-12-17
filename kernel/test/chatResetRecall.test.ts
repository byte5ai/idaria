/**
 * "Reset chat" empties the web chat and stamps `resetAt`; the knowledge graph
 * keeps the chat's turns for memory. The agent's own-chat recall (session
 * tail and session briefing) must start at the reset, so the next turn sees
 * no turn from before it, as in a fresh chat.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { Pool } from 'pg';

import type { LlmProvider, LlmRequest, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import type { ChatTurnInput } from '@idaria/channel-sdk';
import { NativeToolRegistry } from '@idaria/orchestrator';
import { ContextRetriever, createSessionBriefingService } from '@idaria/orchestrator-extras';
import type { SessionSummaryGenerator } from '@idaria/orchestrator-extras';
import type { KnowledgeGraph, LoadSessionBriefingInput } from '@idaria/plugin-api';
import { turnNodeId } from '@idaria/plugin-api';
import { AgentRuntime } from './_helpers/kernelBuiltHolders.js';

type AgentRuntimeOptions = ConstructorParameters<typeof AgentRuntime>[0];

const SCOPE = 'chat-reset';
const RESET_AT = Date.parse('2026-05-03T12:00:00.000Z');

interface StoredTurn {
  readonly time: string;
  readonly userMessage: string;
  readonly assistantAnswer: string;
}

const BEFORE: readonly StoredTurn[] = [1, 2, 3].map((i) => ({
  time: `2026-05-0${String(i)}T08:00:00.000Z`,
  userMessage: `before-${String(i)}`,
  assistantAnswer: `old-answer-${String(i)}`,
}));
const AFTER: readonly StoredTurn[] = [4, 5].map((i) => ({
  time: `2026-05-0${String(i)}T08:00:00.000Z`,
  userMessage: `after-${String(i)}`,
  assistantAnswer: `new-answer-${String(i)}`,
}));

function graphWith(turns: readonly StoredTurn[]): { kg: KnowledgeGraph; ingested: string[] } {
  const ingested: string[] = [];
  const kg = {
    async getSession(scope: string) {
      if (scope !== SCOPE || turns.length === 0) return null;
      return {
        scope,
        turns: turns.map((t) => ({
          turn: { id: turnNodeId(SCOPE, t.time), type: 'Turn' as const, props: { ...t } },
          capturedEntities: [],
        })),
        runId: null,
        agentInvocationIds: [],
        toolCallIds: [],
      };
    },
    async ingestTurn(turn: { scope: string; time: string; userMessage: string }) {
      ingested.push(turn.time);
      return { sessionId: `session:${turn.scope}`, turnId: turnNodeId(turn.scope, turn.time), entityNodeIds: [] };
    },
    async findEntityCapturedTurns() { return []; },
    async searchTurns() { return []; },
    async searchTurnsByEmbedding() { return []; },
    async getNeighbors() { return []; },
    async findEntities() { return []; },
    async listSessions() { return []; },
    async listRecentPlans() { return []; },
    async listRecentProcesses() { return []; },
  } as unknown as KnowledgeGraph;
  return { kg, ingested };
}

describe('session tail after a reset', () => {
  const assemble = (historyStartsAt?: number) =>
    new ContextRetriever(graphWith([...BEFORE, ...AFTER]).kg).assembleForBudget({
      userMessage: 'hallo',
      agentId: 'agent-test',
      sessionScope: SCOPE,
      ...(historyStartsAt !== undefined ? { historyStartsAt } : {}),
    });

  it('leaves out every turn written before the reset', async () => {
    const result = await assemble(RESET_AT);
    const tail = result.included.filter((h) => h.origin === 'tail');
    assert.deepEqual(tail.map((h) => h.turnId).sort(), AFTER.map((t) => turnNodeId(SCOPE, t.time)));
    for (const t of BEFORE) assert.ok(!result.text.includes(t.userMessage), `${t.userMessage} is not recalled`);
    assert.equal(result.stats.candidatePool, AFTER.length);
  });

  it('recalls nothing of the chat right after the reset, like a fresh chat', async () => {
    const result = await new ContextRetriever(graphWith(BEFORE).kg).assembleForBudget({
      userMessage: 'hallo',
      agentId: 'agent-test',
      sessionScope: SCOPE,
      historyStartsAt: RESET_AT,
    });
    assert.equal(result.included.length, 0);
    assert.equal(result.stats.candidatePool, 0);
  });

  it('a chat never reset keeps its whole tail', async () => {
    const result = await assemble();
    assert.equal(result.included.filter((h) => h.origin === 'tail').length, BEFORE.length + AFTER.length);
  });

  it('build() honours the bound as well', async () => {
    const result = await new ContextRetriever(graphWith([...BEFORE, ...AFTER]).kg).build({
      userMessage: 'hallo',
      sessionScope: SCOPE,
      historyStartsAt: RESET_AT,
    });
    assert.deepEqual(result.sources.verbatimTurns.map((t) => t.time), AFTER.map((t) => t.time));
  });
});

class StubGenerator implements SessionSummaryGenerator {
  public seen: string[][] = [];
  async generate(input: { turns: ReadonlyArray<{ userMessage: string }> }): Promise<string> {
    this.seen.push(input.turns.map((t) => t.userMessage));
    return '- summary';
  }
}

describe('session briefing after a reset', () => {
  it('summarises only the turns written since the reset', async () => {
    const { kg } = graphWith([...BEFORE, ...AFTER]);
    const gen = new StubGenerator();
    const svc = createSessionBriefingService({ kg, summaryGenerator: gen, log: () => {} });
    const r = await svc.loadSessionBriefing({ scope: SCOPE, agentId: 'a', historyStartsAt: RESET_AT });
    assert.equal(r.mode, 'briefing');
    assert.deepEqual(gen.seen, [AFTER.map((t) => t.userMessage)]);
  });

  it('is empty when nothing was written since the reset, and reuses no older summary', async () => {
    const summary: StoredTurn = {
      time: '2026-05-03T09:00:00.000Z',
      userMessage: '<session-summary>',
      assistantAnswer: '- old summary',
    };
    const { kg, ingested } = graphWith([...BEFORE, summary]);
    const gen = new StubGenerator();
    const svc = createSessionBriefingService({ kg, summaryGenerator: gen, log: () => {} });
    const r = await svc.loadSessionBriefing({ scope: SCOPE, agentId: 'a', historyStartsAt: RESET_AT });
    assert.equal(r.mode, 'empty');
    assert.equal(r.text, '');
    assert.equal(gen.seen.length, 0);
    assert.equal(ingested.length, 0);
  });

  it('lists only open tasks written since the reset', async () => {
    const queries: unknown[][] = [];
    const pool = {
      async query(_sql: string, params: unknown[]) {
        queries.push(params);
        return {
          rows: [
            { external_id: 't-new', scope: SCOPE, user_message: 'task-new', assistant_answer: 'a', time: AFTER[0]!.time },
            { external_id: 't-old', scope: SCOPE, user_message: 'task-old', assistant_answer: 'a', time: BEFORE[0]!.time },
          ],
        };
      },
    } as unknown as Pool;
    const { kg } = graphWith([...BEFORE, ...AFTER]);
    const svc = createSessionBriefingService({
      kg,
      summaryGenerator: new StubGenerator(),
      pool,
      tenantId: 't',
      log: () => {},
    });
    const r = await svc.loadSessionBriefing({ scope: SCOPE, agentId: 'a', historyStartsAt: RESET_AT });
    assert.equal(queries[0]![2], new Date(RESET_AT).toISOString());
    assert.equal(r.stats.openTasks, 1);
    assert.ok(r.text.includes('task-new'));
    assert.ok(!r.text.includes('task-old'));
  });
});

function textResponse(text: string): LlmResponse {
  return {
    content: [{ type: 'text', text }],
    finishReason: 'stop',
    providerFinishReason: 'end_turn',
    model: 'test',
    usage: { inputTokens: 10, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
  };
}

function provider(): LlmProvider {
  const answer = (_req: LlmRequest): LlmResponse => textResponse('ok');
  return {
    id: 'anthropic',
    capabilities: {
      tools: true,
      vision: true,
      streaming: true,
      promptCaching: true,
      forcedToolChoice: true,
      parallelToolCalls: true,
    },
    complete: async (req: LlmRequest): Promise<LlmResponse> => answer(req),
    stream: (req: LlmRequest): AsyncIterable<LlmStreamEvent> => {
      const response = answer(req);
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'text_delta', text: 'ok' } as LlmStreamEvent;
          yield { type: 'final', response } as LlmStreamEvent;
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

function runtimeWith(chatHistoryStartsAt?: AgentRuntimeOptions['chatHistoryStartsAt']) {
  const recalls: Array<{ historyStartsAt?: number }> = [];
  const briefings: LoadSessionBriefingInput[] = [];
  const contextRetriever = {
    assembleForBudget: async (opts: { historyStartsAt?: number }): Promise<unknown> => {
      recalls.push(opts);
      return {
        text: '',
        included: [],
        excluded: [],
        stats: { candidatePool: 0, compactMode: false, tokensUsed: 0 },
        recalled: undefined,
      };
    },
  } as unknown as AgentRuntimeOptions['contextRetriever'];
  const sessionBriefing = {
    async loadSessionBriefing(input: LoadSessionBriefingInput) {
      briefings.push(input);
      return {
        text: '',
        mode: 'empty' as const,
        stats: { resumeTurns: 0, summaryFound: false, summaryRegenerated: false, openTasks: 0, tokensUsed: 0 },
      };
    },
  };
  const sessionLogger = {
    log: async (): Promise<{ turnExternalId: string }> => ({ turnExternalId: 'turn:x:1' }),
  } as unknown as AgentRuntimeOptions['sessionLogger'];
  const orch = new AgentRuntime({
    provider: provider(),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 2,
    domainTools: [],
    nativeToolRegistry: new NativeToolRegistry(),
    sessionLogger,
    contextRetriever,
    sessionBriefing,
    ...(chatHistoryStartsAt ? { chatHistoryStartsAt } : {}),
  });
  return { orch, recalls, briefings };
}

const turn = (): ChatTurnInput => ({ userMessage: 'Was haben wir besprochen?', sessionScope: SCOPE, userId: 'u1' });

describe('agent runtime: the reset bounds the recall of its chat', () => {
  it('passes the chat reset to the tail and the briefing', async () => {
    const asked: string[] = [];
    const w = runtimeWith(async (scope) => {
      asked.push(scope);
      return RESET_AT;
    });
    await w.orch.runTurn(turn());
    assert.deepEqual(asked, [SCOPE]);
    assert.equal(w.recalls.length, 1);
    assert.equal(w.recalls[0]!.historyStartsAt, RESET_AT);
    assert.equal(w.briefings.length, 1);
    assert.equal(w.briefings[0]!.historyStartsAt, RESET_AT);
  });

  it('a chat never reset gets no bound', async () => {
    const w = runtimeWith(async () => undefined);
    await w.orch.runTurn(turn());
    assert.equal(w.recalls[0]!.historyStartsAt, undefined);
    assert.equal(w.briefings[0]!.historyStartsAt, undefined);
  });

  it('a failing lookup costs the bound, never the turn', async () => {
    const w = runtimeWith(async () => {
      throw new Error('store down');
    });
    const result = await w.orch.runTurn(turn());
    assert.equal(result.answer, 'ok');
    assert.equal(w.recalls.length, 1);
    assert.equal(w.recalls[0]!.historyStartsAt, undefined);
  });
});
