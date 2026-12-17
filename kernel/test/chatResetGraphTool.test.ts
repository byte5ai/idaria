/**
 * "Reset chat" starts the chat over for the agent: its own
 * `query_knowledge_graph` read of the reset chat leaves out every turn written
 * before the reset, as the session tail and the briefing do. The graph keeps
 * those turns, and other chats read unchanged.
 */
import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';
import { KnowledgeGraphTool } from '@idaria/orchestrator';

import type { ChatTurnInput } from '../packages/harness-channel-sdk/src/chatAgent.js';
import { NativeToolRegistry } from '../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import { REQUEST, scriptedModel, text, toolCalls, toolResultContents } from './_helpers/replayTurnFixture.js';
import { AgentRuntime } from './_helpers/kernelBuiltHoldersSrc.js';

const USER = 'user-anna';
const CHAT = REQUEST.sessionScope!;
/** The chat's graph scope: the runtime's agent is `default` here. */
const OWN = `default::${CHAT}`;
const OTHER = 'default::talk-other';
const RESET_AT = Date.parse('2026-05-03T12:00:00.000Z');

async function seed(): Promise<InMemoryKnowledgeGraph> {
  const g = new InMemoryKnowledgeGraph();
  const write = (scope: string, time: string, userMessage: string, displayName: string) =>
    g.ingestTurn({
      scope,
      userId: USER,
      time,
      userMessage,
      assistantAnswer: 'ok',
      entityRefs: [{ system: 'odoo', model: 'project.project', id: displayName, displayName, op: 'read' }],
    });
  await write(OWN, '2026-05-02T08:00:00.000Z', 'Kranich vor dem Reset', 'Projekt Alt');
  await write(OWN, '2026-05-04T08:00:00.000Z', 'Kranich nach dem Reset', 'Projekt Neu');
  await write(OTHER, '2026-05-01T08:00:00.000Z', 'Kranich im anderen Chat', 'Projekt Anders');
  return g;
}

const parse = (s: string): Record<string, unknown> => JSON.parse(s) as Record<string, unknown>;
const userView = { userId: USER, agentScopePrefix: 'default::', ownScope: OWN };
const history = { scope: OWN, startsAt: RESET_AT };

describe('query_knowledge_graph after a reset', () => {
  let tool: KnowledgeGraphTool;
  beforeEach(async () => {
    tool = new KnowledgeGraphTool(await seed());
  });

  it('session_summary of the reset chat starts at the reset', async () => {
    const out = parse(await tool.handle({ query: 'session_summary', scope: OWN }, userView, history));
    const texts = JSON.stringify(out['turns']);
    assert.match(texts, /nach dem Reset/);
    assert.doesNotMatch(texts, /vor dem Reset/);
    const unbounded = parse(await tool.handle({ query: 'session_summary', scope: OWN }, userView));
    assert.match(JSON.stringify(unbounded['turns']), /vor dem Reset/, 'CONTROL: the graph keeps the turn');
  });

  it('a reset chat with nothing written since reads like a missing one', async () => {
    const out = parse(
      await tool.handle({ query: 'session_summary', scope: OWN }, userView, { scope: OWN, startsAt: Date.now() }),
    );
    assert.deepEqual(out, { scope: OWN, error: 'not_found' });
  });

  it('search_turns leaves the earlier turns of the reset chat out, other chats in', async () => {
    const out = parse(await tool.handle({ query: 'search_turns', text: 'Kranich' }, userView, history));
    const messages = (out['hits'] as Array<{ userMessage: string }>).map((h) => h.userMessage).sort();
    assert.deepEqual(messages, ['Kranich im anderen Chat', 'Kranich nach dem Reset']);
  });

  it('find_entity, list_sessions and stats count only what the reset chat kept', async () => {
    const entities = parse(await tool.handle({ query: 'find_entity', name_contains: 'Projekt' }, userView, history));
    const names = (entities['entities'] as Array<{ displayName: string }>).map((e) => e.displayName).sort();
    assert.deepEqual(names, ['Projekt Anders', 'Projekt Neu']);
    const sessions = parse(await tool.handle({ query: 'list_sessions' }, userView, history));
    const own = (sessions['sessions'] as Array<{ scope: string; turnCount: number; firstAt: string }>).find(
      (s) => s.scope === OWN,
    );
    assert.equal(own?.turnCount, 1);
    assert.equal(own?.firstAt, '2026-05-04T08:00:00.000Z');
    const stats = parse(await tool.handle({ query: 'stats' }, undefined, history));
    assert.equal(stats['turns'], 2);
  });
});

describe('agent runtime: the graph tool reads a reset chat from its reset', () => {
  beforeEach(() => {
    mock.method(console, 'warn', () => undefined);
    mock.method(console, 'log', () => undefined);
  });
  afterEach(() => mock.restoreAll());

  it('passes the chat reset to query_knowledge_graph', async () => {
    const graph = await seed();
    const model = scriptedModel([
      toolCalls(['query_knowledge_graph', { query: 'session_summary', scope: OWN }]),
      text('fertig'),
    ]);
    const asked: string[] = [];
    const agentRuntime = new AgentRuntime({
      provider: model.provider,
      model: 'test',
      maxTokens: 1024,
      maxToolIterations: 4,
      domainTools: [],
      nativeToolRegistry: new NativeToolRegistry(),
      knowledgeGraph: graph,
      chatHistoryStartsAt: async (scope: string) => {
        asked.push(scope);
        return RESET_AT;
      },
    });

    const input: ChatTurnInput = { ...REQUEST, userId: USER };
    await agentRuntime.runTurn(input);

    assert.ok(asked.includes(CHAT), 'the runtime asked for the reset of the turn’s chat');
    const result = toolResultContents(model.requests[1]).join('\n');
    assert.match(result, /nach dem Reset/);
    assert.doesNotMatch(result, /vor dem Reset/);
  });
});
