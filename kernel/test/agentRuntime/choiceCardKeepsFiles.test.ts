/**
 * A turn that builds a file or a diagram and then ends on a choice card or an
 * MCP input card delivers them beside the card, on the buffered and the
 * streaming path, and its turn record names them like a normal turn's record
 * does. Follow-up chips the same batch scheduled stay suppressed while the
 * card is pending.
 *
 * Drives the real `AgentRuntime` (source instance) with a scripted provider,
 * the real `ClarifyingQuestionTool` and `SuggestFollowUpsTool`, a stand-in
 * office tool and diagram tool whose attachment sinks work like the plugins',
 * and a stand-in MCP tool that parks its input request like `McpManager` does.
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { LlmProvider, LlmRequest, LlmResponse, LlmStreamEvent } from '@idaria/llm-provider';
import type { ChatStreamEvent } from '../../packages/harness-channel-sdk/src/index.js';
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import { ClarifyingQuestionTool } from '../../packages/harness-agent-runtime/src/tools/clarifyingQuestionTool.js';
import { SuggestFollowUpsTool } from '../../packages/harness-agent-runtime/src/tools/suggestFollowUpsTool.js';
import {
  InMemoryPendingMcpInputStore,
  mcpInputRequiredSentinel,
  type PendingMcpInput,
} from '../../packages/harness-agent-runtime/src/mcp/pendingMcpInput.js';
import type { SessionLogEntry } from '../../packages/harness-agent-runtime/src/sessionLogger.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';

const FILE_URL = '/files/office/fahrten-oktober.xlsx';
const FILE_NAME = 'fahrten-oktober.xlsx';
const DIAGRAM_URL = '/files/diagrams/fahrten.png';
const DIAGRAM_ALT = 'Fahrten im Oktober';
const CHOICE = {
  question: 'Brauchst du sie zusätzlich als Word-Dokument?',
  options: [{ label: 'Ja, als Word' }, { label: 'Nein, Excel reicht' }],
};

type Call = { id: string; name: string; input: unknown };

function toolCallResponse(calls: Call[]): LlmResponse {
  return {
    content: calls.map((c) => ({ type: 'tool_call', id: c.id, name: c.name, input: c.input })),
    finishReason: 'tool_calls',
    providerFinishReason: 'tool_use',
    model: 'test',
    usage: { inputTokens: 50, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0 },
  } as LlmResponse;
}

/** Serves the same script to `complete()` (buffered) and `stream()`. */
function scriptedProvider(responses: LlmResponse[]): { provider: LlmProvider; calls: () => number } {
  let idx = 0;
  const next = (): LlmResponse => {
    const r = responses[idx];
    if (!r) throw new Error(`no scripted response for provider call ${String(idx + 1)}`);
    idx += 1;
    return r;
  };
  const provider = {
    id: 'anthropic',
    capabilities: {
      tools: true,
      vision: true,
      streaming: true,
      promptCaching: true,
      forcedToolChoice: true,
      parallelToolCalls: true,
    },
    complete: async (_req: LlmRequest): Promise<LlmResponse> => next(),
    stream: (_req: LlmRequest): AsyncIterable<LlmStreamEvent> => {
      const response = next();
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'final', response } as LlmStreamEvent;
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  };
  return { provider: provider as unknown as LlmProvider, calls: () => idx };
}

const MCP_RECORD: PendingMcpInput = {
  correlationId: 'corr-3208',
  serverId: 'srv-crm',
  serverName: 'Kunden-CRM',
  toolName: 'create_ticket',
  originalArgs: {},
  inputRequests: [{ name: 'ticketTitle', required: true }],
  replayDepth: 0,
};

function harness(calls: Call[]): {
  agentRuntime: AgentRuntime;
  logged: SessionLogEntry[];
  providerCalls: () => number;
  followUps: SuggestFollowUpsTool;
} {
  const registry = new NativeToolRegistry();
  let pending: Array<{ kind: string; payload: unknown }> = [];
  const sink = (): Array<{ kind: string; payload: unknown }> | undefined => {
    if (pending.length === 0) return undefined;
    const out = pending;
    pending = [];
    return out;
  };
  registry.register('create_xlsx', {
    agentId: '@idaria/plugin-office',
    handler: async () => {
      pending.push({
        kind: 'file',
        payload: {
          url: FILE_URL,
          altText: FILE_NAME,
          mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          sizeBytes: 4096,
          producer: 'xlsx',
        },
      });
      return `Datei ${FILE_NAME} erstellt.`;
    },
    spec: {
      name: 'create_xlsx',
      description: 'builds a spreadsheet (test)',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    } as never,
    attachmentSink: sink,
  });
  registry.register('render_diagram', {
    agentId: '@idaria/diagrams',
    handler: async () => {
      pending.push({
        kind: 'diagram',
        payload: { kind: 'image', url: DIAGRAM_URL, altText: DIAGRAM_ALT, diagramKind: 'mermaid', cacheHit: false },
      });
      return 'Diagramm gerendert.';
    },
    spec: {
      name: 'render_diagram',
      description: 'renders a diagram (test)',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    } as never,
  });
  const store = new InMemoryPendingMcpInputStore();
  registry.register('mcp__crm__create_ticket', {
    agentId: '@test/tools',
    handler: async () => {
      assert.equal(store.put(MCP_RECORD), 'stored');
      return mcpInputRequiredSentinel(MCP_RECORD);
    },
    spec: {
      name: 'mcp__crm__create_ticket',
      description: 'creates a CRM ticket (test)',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    } as never,
  });
  const logged: SessionLogEntry[] = [];
  const sessionLogger = {
    log: async (entry: SessionLogEntry): Promise<{ turnExternalId: string }> => {
      logged.push(entry);
      return { turnExternalId: `turn:${entry.scope}:stub` };
    },
  } as unknown as ConstructorParameters<typeof AgentRuntime>[0]['sessionLogger'];
  const { provider, calls: providerCalls } = scriptedProvider([
    toolCallResponse(calls),
    // A second call would mean the card did not end the turn.
    toolCallResponse([]),
  ]);
  const followUps = new SuggestFollowUpsTool();
  const agentRuntime = new AgentRuntime({
    provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 5,
    domainTools: [],
    nativeToolRegistry: registry,
    clarifyingQuestionTool: new ClarifyingQuestionTool(),
    suggestFollowUpsTool: followUps,
    pendingMcpInput: store,
    sessionLogger,
  });
  return { agentRuntime, logged, providerCalls, followUps };
}

const FOLLOW_UPS: Call = {
  id: 'tu-9',
  name: 'suggest_follow_ups',
  input: {
    options: [
      { label: 'Als PDF', prompt: 'Bitte auch als PDF.' },
      { label: 'Summe zeigen', prompt: 'Zeig mir die Summe.' },
    ],
  },
};

const FILE_THEN_CARD: Call[] = [
  { id: 'tu-1', name: 'create_xlsx', input: {} },
  { id: 'tu-2', name: 'ask_user_choice', input: CHOICE },
  FOLLOW_UPS,
];

const FILE_AND_DIAGRAM_THEN_MCP_CARD: Call[] = [
  { id: 'tu-1', name: 'create_xlsx', input: {} },
  { id: 'tu-2', name: 'render_diagram', input: {} },
  { id: 'tu-3', name: 'mcp__crm__create_ticket', input: {} },
  FOLLOW_UPS,
];

function assertRecordNamesFile(logged: SessionLogEntry[], card: RegExp = /\[Rückfrage\] Brauchst du sie zusätzlich als Word-Dokument\?/): void {
  assert.equal(logged.length, 1, 'one turn record');
  const row = logged[0]!;
  assert.match(row.assistantAnswer, card);
  assert.match(row.assistantAnswer, /agent-runtime:rendered_attachments/);
  assert.match(row.assistantAnswer, /kind=file producer=xlsx name="fahrten-oktober\.xlsx"/);
}

type DoneWithCards = ChatStreamEvent & {
  pendingClarifyingQuestion?: { question: string };
  pendingMcpInput?: { correlationId: string };
  fileAttachments?: Array<{ url: string }>;
  attachments?: Array<{ url: string }>;
  followUpOptions?: unknown;
};

async function streamDone(agentRuntime: AgentRuntime, userMessage: string): Promise<DoneWithCards> {
  const events: ChatStreamEvent[] = [];
  for await (const ev of agentRuntime.chatStream({ userMessage, sessionScope: 's-1', userId: 'u1' })) {
    events.push(ev);
  }
  const done = events.find((e) => e.type === 'done') as DoneWithCards | undefined;
  assert.ok(done, 'no done event');
  return done;
}

describe('a choice card does not swallow the files of its turn', () => {
  it('buffered: the file goes out beside the card and the record names it', async () => {
    const h = harness(FILE_THEN_CARD);
    const turn = await h.agentRuntime.runTurn({ userMessage: 'Excel bitte', sessionScope: 's-1', userId: 'u1' });

    assert.equal(h.providerCalls(), 1, 'the card ended the turn');
    assert.equal(turn.pendingClarifyingQuestion?.question, CHOICE.question);
    assert.deepEqual(
      (turn.fileAttachments ?? []).map((f) => [f.url, f.altText, f.producer]),
      [[FILE_URL, FILE_NAME, 'xlsx']],
    );
    assert.equal(turn.followUpOptions, undefined, 'no follow-up chips beside a pending card');
    assert.equal(h.followUps.hasPending(), false, 'the scheduled chips were drained, not left for the next turn');
    assertRecordNamesFile(h.logged);
  });

  it('buffered: the channel answer carries the card and the file', async () => {
    const h = harness(FILE_THEN_CARD);
    const answer = await h.agentRuntime.chat({ userMessage: 'Excel bitte', sessionScope: 's-1', userId: 'u1' });

    assert.equal(answer.interactive?.kind, 'choice');
    assert.ok(
      (answer.attachments ?? []).some((a) => a.kind === 'file' && a.url === FILE_URL),
      `expected the file among ${JSON.stringify(answer.attachments)}`,
    );
  });

  it('streaming: the done event carries the card and the file', async () => {
    const h = harness(FILE_THEN_CARD);
    const done = await streamDone(h.agentRuntime, 'Excel bitte');
    assert.equal(h.providerCalls(), 1, 'the card ended the turn');
    assert.equal(done.pendingClarifyingQuestion?.question, CHOICE.question);
    assert.deepEqual(
      (done.fileAttachments ?? []).map((f) => f.url),
      [FILE_URL],
    );
    assert.equal(done.followUpOptions, undefined);
    assert.equal(h.followUps.hasPending(), false);
    assertRecordNamesFile(h.logged);
  });

  it('buffered: an MCP input card keeps the file and the diagram of its batch', async () => {
    const h = harness(FILE_AND_DIAGRAM_THEN_MCP_CARD);
    const turn = await h.agentRuntime.runTurn({ userMessage: 'Ticket bitte', sessionScope: 's-1', userId: 'u1' });

    assert.equal(h.providerCalls(), 1, 'the card ended the turn');
    assert.equal(turn.pendingMcpInput?.correlationId, MCP_RECORD.correlationId);
    assert.deepEqual((turn.fileAttachments ?? []).map((f) => f.url), [FILE_URL]);
    assert.deepEqual((turn.attachments ?? []).map((a) => a.url), [DIAGRAM_URL]);
    assert.equal(turn.followUpOptions, undefined);
    assert.equal(h.followUps.hasPending(), false);
    assertRecordNamesFile(h.logged, /Kunden-CRM/);
    assert.match(h.logged[0]!.assistantAnswer, /kind=mermaid alt="Fahrten im Oktober"/);
  });

  it('streaming: an MCP input card keeps the file and the diagram of its batch', async () => {
    const h = harness(FILE_AND_DIAGRAM_THEN_MCP_CARD);
    const done = await streamDone(h.agentRuntime, 'Ticket bitte');

    assert.equal(h.providerCalls(), 1, 'the card ended the turn');
    assert.equal(done.pendingMcpInput?.correlationId, MCP_RECORD.correlationId);
    assert.deepEqual((done.fileAttachments ?? []).map((f) => f.url), [FILE_URL]);
    assert.deepEqual((done.attachments ?? []).map((a) => a.url), [DIAGRAM_URL]);
    assert.equal(done.followUpOptions, undefined);
    assertRecordNamesFile(h.logged, /Kunden-CRM/);
    assert.match(h.logged[0]!.assistantAnswer, /kind=mermaid alt="Fahrten im Oktober"/);
  });

  it('a card without a file adds no attachments and no digest', async () => {
    const h = harness([{ id: 'tu-1', name: 'ask_user_choice', input: CHOICE }]);
    const turn = await h.agentRuntime.runTurn({ userMessage: 'Frag mich', sessionScope: 's-1', userId: 'u1' });

    assert.equal(turn.fileAttachments, undefined);
    assert.equal(turn.attachments, undefined);
    assert.equal(h.logged.length, 1);
    assert.doesNotMatch(h.logged[0]!.assistantAnswer, /rendered_attachments/);
  });
});
