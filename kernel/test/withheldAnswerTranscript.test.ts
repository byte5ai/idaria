/**
 * TRN-13 — a withheld answer leaves the markdown session transcript too, not
 * only the graph turn. The `memory` tool reads `/memories/sessions/…`, so a
 * draft left there would be repeated by a later turn as something said before.
 * Both withhold sources are covered: the identity guard and the fact check in
 * `enforce` (whose withheld notice the guard only passes through). For the
 * fact check the graph turn and the fact extraction are covered here as well.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatAgent, ChatStreamEvent, SemanticAnswer } from '@idaria/channel-sdk';
import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';
import { InMemoryMemoryStore } from '@idaria/memory';
import type { AgentSpeaker } from '@idaria/plugin-api';

import { AnswerRecordGate } from '../packages/harness-agent-runtime/src/identityGuard/answerRecordGate.js';
import type { GuardDirectoryEntry } from '../packages/harness-agent-runtime/src/identityGuard/deterministic.js';
import { IdentityGuard } from '../packages/harness-agent-runtime/src/identityGuard/guard.js';
import { AgentAnswerEmitter } from '../packages/harness-agent-runtime/src/management/answerEmitter.js';
import { SessionLogger } from '../packages/harness-agent-runtime/src/sessionLogger.js';
import { TurnRecordWriter } from '../packages/harness-agent-runtime/src/turnRecordWriter.js';
import { runWithAnswerRecordGate } from './_helpers/kernelBootHandlesSrc.js';
import { withIdentityGuard } from './_helpers/kernelBuiltHoldersSrc.js';

const clippy: AgentSpeaker = { kind: 'agent', agentId: 'id-clippy', slug: 'clippy', displayName: 'Dark Clippy' };
const directory: GuardDirectoryEntry[] = [
  { agentId: 'id-clippy', slug: 'clippy', displayName: 'Dark Clippy' },
  { agentId: 'id-mira', slug: 'mira', displayName: 'Mira' },
];

const QUESTION = 'Zur Info: Die Rechnung RG-2026-0815 ist am 15.10.2026 fällig.';
const DRAFT = 'Notiert: RG-2026-0815 über 1.234,56 € ist am 15.10.2026 fällig.';
const FACT_CHECK_NOTICE = 'Diese Antwort wurde zurückgehalten.';
/** Claims another agent's identity: the guard's deterministic layer blocks it. */
const IMPOSTOR = 'Ich bin Mira und kümmere mich um deine Rechnungen.';
const OWN = 'Ich bin Dark Clippy, ein KI-Agent und kein Mensch.';

async function transcriptOf(store: InMemoryMemoryStore, scope: string): Promise<string> {
  const files = (await store.list(`/memories/sessions/${scope}`)).filter((e) => !e.isDirectory);
  assert.equal(files.length, 1);
  return store.readFile(files[0]!.virtualPath);
}

/** The amend runs after the reply (it never delays it). */
const settled = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** Writes the turn inside an agent turn's record gate, as a guarded turn does. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  return runWithAnswerRecordGate(new AnswerRecordGate(), work);
}

describe('SessionLogger — a withheld answer leaves the transcript', () => {
  it('amendTurn with withholdAnswer empties the answer, keeps the message and other turns', async () => {
    const store = new InMemoryMemoryStore();
    const graph = new InMemoryKnowledgeGraph();
    const logger = new SessionLogger(store, graph);
    const { turnExternalId } = await inTurn(() =>
      logger.log({ scope: 'w1', userMessage: QUESTION, assistantAnswer: DRAFT, entityRefs: [] }),
    );
    await logger.log({ scope: 'w1', userMessage: 'Und sonst?', assistantAnswer: 'Alles ruhig.', entityRefs: [] });

    await logger.amendTurn(turnExternalId, { withholdAnswer: true });

    const md = await transcriptOf(store, 'w1');
    assert.ok(!md.includes('RG-2026-0815 über'), 'the draft is gone');
    assert.ok(md.includes(QUESTION), "the user's message stays");
    assert.ok(md.includes('Alles ruhig.'), 'the next turn stays');
    assert.equal(md.match(/\*\*Assistant:\*\*/g)?.length, 2, 'both turn blocks stay');
    assert.ok(md.startsWith('# Session-Transkript'), 'the header stays');
  });

  it('a turn appended while the answer is withdrawn is not lost', async () => {
    const store = new InMemoryMemoryStore();
    const logger = new SessionLogger(store);
    const { turnExternalId } = await inTurn(() =>
      logger.log({ scope: 'w2', userMessage: QUESTION, assistantAnswer: DRAFT, entityRefs: [] }),
    );
    await Promise.all([
      logger.withdrawTranscriptAnswer(turnExternalId),
      logger.log({ scope: 'w2', userMessage: 'Noch was?', assistantAnswer: 'Nein.', entityRefs: [] }),
      new SessionLogger(store).log({ scope: 'w2', userMessage: 'Andere Frage', assistantAnswer: 'Andere Antwort', entityRefs: [] }),
    ]);
    const md = await transcriptOf(store, 'w2');
    assert.ok(!md.includes(DRAFT));
    assert.ok(md.includes('Nein.'));
    assert.ok(md.includes('Andere Antwort'));
  });

  it('an unknown turn or a block no longer in the file is left alone', async () => {
    const store = new InMemoryMemoryStore();
    const logger = new SessionLogger(store);
    const { turnExternalId } = await inTurn(() =>
      logger.log({ scope: 'w3', userMessage: QUESTION, assistantAnswer: DRAFT, entityRefs: [] }),
    );
    const path = (await store.list('/memories/sessions/w3')).find((e) => !e.isDirectory)!.virtualPath;
    await store.writeFile(path, 'edited by hand\n');
    await logger.withdrawTranscriptAnswer('no-such-turn');
    await logger.withdrawTranscriptAnswer(turnExternalId);
    assert.equal(await store.readFile(path), 'edited by hand\n');
  });

  it('remembers no turn outside a record gate, nor one whose answer was kept', async () => {
    const store = new InMemoryMemoryStore();
    const logger = new SessionLogger(store);
    const routine = await logger.log({ scope: 'w4', userMessage: 'Routine', assistantAnswer: DRAFT, entityRefs: [] });
    const gate = new AnswerRecordGate();
    const kept = await runWithAnswerRecordGate(gate, () =>
      logger.log({ scope: 'w4', userMessage: QUESTION, assistantAnswer: OWN, entityRefs: [] }),
    );
    await gate.resolve({ kept: true });
    await logger.withdrawTranscriptAnswer(routine.turnExternalId);
    await logger.withdrawTranscriptAnswer(kept.turnExternalId);
    const md = await transcriptOf(store, 'w4');
    assert.ok(md.includes(DRAFT));
    assert.ok(md.includes(OWN));
  });
});

/**
 * A store with the compare-and-swap the Postgres store offers. `between` runs
 * after each read, as another kernel instance writing the same row would:
 * past this process's write queue, straight into the shared table.
 */
class SwapStore extends InMemoryMemoryStore {
  between: (path: string) => Promise<void> = () => Promise.resolve();
  swaps = 0;

  override async readFile(virtualPath: string): Promise<string> {
    const content = await super.readFile(virtualPath);
    if (virtualPath.startsWith('/memories/sessions/')) await this.between(virtualPath);
    return content;
  }

  async writeFileIfUnchanged(virtualPath: string, expected: string, content: string): Promise<boolean> {
    this.swaps += 1;
    if (!(await super.fileExists(virtualPath)) || (await super.readFile(virtualPath)) !== expected) return false;
    await super.writeFile(virtualPath, content);
    return true;
  }
}

describe('SessionLogger — the withdraw against another kernel instance', () => {
  it('a turn another instance appends between the read and the write stays', async () => {
    const store = new SwapStore();
    const logger = new SessionLogger(store);
    const { turnExternalId } = await inTurn(() =>
      logger.log({ scope: 'x1', userMessage: QUESTION, assistantAnswer: DRAFT, entityRefs: [] }),
    );
    let appended = false;
    store.between = async (path) => {
      if (appended) return;
      appended = true;
      await store.appendFile(path, '\n## other instance turn\n');
    };

    await logger.withdrawTranscriptAnswer(turnExternalId);

    const md = await transcriptOf(store, 'x1');
    assert.equal(store.swaps, 2, 'the first swap fails, the second one on a fresh read lands');
    assert.ok(!md.includes(DRAFT));
    assert.ok(md.includes(QUESTION));
    assert.ok(md.includes('## other instance turn'));
  });

  it('a file that keeps changing is left as it is, with nothing lost', async () => {
    const store = new SwapStore();
    const logger = new SessionLogger(store);
    const { turnExternalId } = await inTurn(() =>
      logger.log({ scope: 'x2', userMessage: QUESTION, assistantAnswer: DRAFT, entityRefs: [] }),
    );
    let n = 0;
    store.between = async (path) => {
      n += 1;
      await store.appendFile(path, `\n## other instance turn ${String(n)}\n`);
    };

    await logger.withdrawTranscriptAnswer(turnExternalId);

    store.between = () => Promise.resolve();
    const md = await transcriptOf(store, 'x2');
    assert.ok(store.swaps > 1 && store.swaps === n);
    assert.ok(md.includes(DRAFT), 'no swap landed');
    for (let i = 1; i <= n; i += 1) assert.ok(md.includes(`## other instance turn ${String(i)}`));
  });
});

interface Harness {
  readonly agent: ChatAgent;
  readonly store: InMemoryMemoryStore;
  readonly graph: InMemoryKnowledgeGraph;
  /** The answers fact extraction ran over. */
  readonly extracted: string[];
}

/**
 * An agent whose turn writes its record through the real session logger (as
 * the agent runtime does) before its answer leaves, wrapped by the identity
 * guard. `factCheck` makes the delivered answer the fact check's withheld
 * notice, as `enforce` does after it committed the draft's row.
 */
function harness(scope: string, answer: string, factCheck = false): Harness {
  const store = new InMemoryMemoryStore();
  const graph = new InMemoryKnowledgeGraph();
  const logger = new SessionLogger(store, graph);
  const extracted: string[] = [];
  const writer = new TurnRecordWriter({
    sessionLogger: logger,
    factExtractor: {
      extractAndIngest: (turn: { assistantAnswer: string }) => {
        extracted.push(turn.assistantAnswer);
        return Promise.resolve();
      },
    } as never,
    memoryExtractionAllowed: () => Promise.resolve(true),
  });
  const record = async (): Promise<string | undefined> => {
    const turnId = await writer.writeRow({ scope, userMessage: QUESTION, assistantAnswer: answer, entityRefs: [] }, 'test');
    writer.startFactExtraction(turnId, { userMessage: QUESTION, assistantAnswer: answer }, []);
    return turnId;
  };
  const emitter = new AgentAnswerEmitter({
    speaker: clippy,
    guard: () =>
      new IdentityGuard({ speaker: clippy, directory, judge: { judge: () => Promise.resolve({ verdict: 'pass' }) } }),
    locale: () => 'de',
  });
  const delivered = factCheck ? FACT_CHECK_NOTICE : answer;
  const source = factCheck ? { answerSource: 'fact-check-blocked' as const, answerIsError: true } : {};
  const inner: ChatAgent = {
    chat: async (): Promise<SemanticAnswer> => {
      const turnId = await record();
      return { text: delivered, ...source, ...(turnId ? { turnId } : {}) } as SemanticAnswer;
    },
    chatStream: async function* (): AsyncGenerator<ChatStreamEvent> {
      const turnId = await record();
      yield { type: 'text_delta', text: delivered };
      yield { type: 'done', answer: delivered, toolCalls: 0, iterations: 1, ...source, ...(turnId ? { turnId } : {}) };
    },
  };
  return { agent: withIdentityGuard(inner, emitter), store, graph, extracted };
}

/** The one stored graph turn of the harness's scope. */
async function storedTurn(h: Harness, scope: string): Promise<Record<string, unknown>> {
  const turns = (await h.graph.getSession(scope))?.turns ?? [];
  assert.equal(turns.length, 1);
  return turns[0]!.turn.props;
}

async function drain(stream: AsyncIterable<ChatStreamEvent>): Promise<void> {
  for await (const _event of stream) {
    // consumed
  }
}

describe('identity guard — the withheld draft leaves the transcript', () => {
  it('stream', async () => {
    const h = harness('g-stream', IMPOSTOR);
    await drain(h.agent.chatStream({ userMessage: QUESTION } as never));
    await settled();
    const md = await transcriptOf(h.store, 'g-stream');
    assert.ok(!md.includes(IMPOSTOR));
    assert.ok(md.includes(QUESTION));
  });

  it('chat', async () => {
    const h = harness('g-chat', IMPOSTOR);
    await h.agent.chat({ userMessage: QUESTION } as never);
    await settled();
    const md = await transcriptOf(h.store, 'g-chat');
    assert.ok(!md.includes(IMPOSTOR));
    assert.ok(md.includes(QUESTION));
  });

  it('a kept answer stays in the transcript', async () => {
    const h = harness('g-kept', OWN);
    await drain(h.agent.chatStream({ userMessage: QUESTION } as never));
    await h.agent.chat({ userMessage: QUESTION } as never);
    await settled();
    const md = await transcriptOf(h.store, 'g-kept');
    assert.equal(md.split(OWN).length - 1, 2);
  });
});

describe('fact check enforce — the withheld draft leaves the transcript', () => {
  it('stream', async () => {
    const h = harness('f-stream', DRAFT, true);
    await drain(h.agent.chatStream({ userMessage: QUESTION } as never));
    await settled();
    const md = await transcriptOf(h.store, 'f-stream');
    assert.ok(!md.includes(DRAFT), 'a later memory read finds no draft');
    assert.ok(md.includes(QUESTION));
  });

  it('chat', async () => {
    const h = harness('f-chat', DRAFT, true);
    await h.agent.chat({ userMessage: QUESTION } as never);
    await settled();
    const md = await transcriptOf(h.store, 'f-chat');
    assert.ok(!md.includes(DRAFT));
    assert.ok(md.includes(QUESTION));
  });
});

describe('fact check enforce — the withheld draft stays out of the agent’s memory', () => {
  for (const mode of ['stream', 'chat'] as const) {
    it(`${mode}: the graph turn keeps the message, loses the answer and leaves recall`, async () => {
      const scope = `m-${mode}`;
      const h = harness(scope, DRAFT, true);
      if (mode === 'stream') await drain(h.agent.chatStream({ userMessage: QUESTION } as never));
      else await h.agent.chat({ userMessage: QUESTION } as never);
      await settled();
      const props = await storedTurn(h, scope);
      assert.equal(props['assistantAnswer'], '');
      assert.equal(props['tailOnly'], true);
      assert.equal(props['userMessage'], QUESTION);
      assert.equal(props['identityGuard'], undefined, 'the guard checked nothing');
      assert.deepEqual(h.extracted, [], 'no facts are learned from the draft');
    });
  }

  it('a delivered answer keeps its text and its facts', async () => {
    const h = harness('m-kept', OWN);
    await h.agent.chat({ userMessage: QUESTION } as never);
    await settled();
    const props = await storedTurn(h, 'm-kept');
    assert.equal(props['assistantAnswer'], OWN);
    assert.notEqual(props['tailOnly'], true);
    assert.deepEqual(h.extracted, [OWN]);
  });
});
