import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { InMemoryMemoryStore } from '@idaria/memory';
import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';
import { SessionLogger } from '@idaria/orchestrator';
import { backfillGraph } from '@idaria/orchestrator-extras';

describe('backfillGraph', () => {
  it('restores the session and its turns, tail-only and without entities (#2724)', async () => {
    // 1. Create an "original" session by logging through the real pipeline.
    const store = new InMemoryMemoryStore();
    const liveGraph = new InMemoryKnowledgeGraph();
    const logger = new SessionLogger(store, liveGraph);

    await logger.log({
      scope: 'backfill',
      userMessage: 'Q1',
      assistantAnswer: 'A1',
      toolCalls: 2,
      iterations: 1,
      entityRefs: [
        { system: 'odoo', model: 'hr.employee', id: 42, displayName: 'Employee 42', op: 'read' },
      ],
    });
    await logger.log({
      scope: 'backfill',
      userMessage: 'Q2',
      assistantAnswer: 'A2',
      toolCalls: 1,
      iterations: 1,
      entityRefs: [
        { system: 'confluence', model: 'confluence.page', id: '100', displayName: 'Wiki', op: 'read' },
      ],
    });

    // 2. Build a fresh graph and replay from the stored markdown.
    const restored = new InMemoryKnowledgeGraph();
    const result = await backfillGraph(store, restored);

    assert.equal(result.scopes, 1);
    assert.equal(result.turns, 2);
    assert.equal(result.skippedFiles.length, 0);

    // 3. Same session, same turns in order; the turns are continuity only:
    //    tail-only, unprotected, no entity anchors.
    const view = await restored.getSession('backfill');
    assert.ok(view);
    assert.deepEqual(
      view.turns.map((t) => t.turn.props['userMessage']),
      ['Q1', 'Q2'],
    );
    for (const { turn, entities } of view.turns) {
      assert.equal(turn.props['tailOnly'], true);
      assert.equal(turn.props['unprotected'], true);
      assert.equal(entities.length, 0);
    }
    const restoredStats = await restored.stats();
    assert.equal(restoredStats.byNodeType['Turn'], 2);
    assert.equal(restoredStats.byNodeType['OdooEntity'] ?? 0, 0);
  });

  it('returns an empty result when no sessions directory exists', async () => {
    const store = new InMemoryMemoryStore();
    const graph = new InMemoryKnowledgeGraph();
    const result = await backfillGraph(store, graph);
    assert.deepEqual(result, {
      scopes: 0,
      files: 0,
      turns: 0,
      existingTurns: 0,
      skippedFiles: [],
    });
  });
});

// #2612 / ADR-0428 — a turn written while the agent's automatic memory was off
// (or after a scoped tool read) is replayed tail-only, so the startup backfill
// does not turn it into cross-session recall.
describe('backfillGraph keeps tail-only turns tail-only (#2612)', () => {
  async function loggedAndReplayed(): Promise<{ restored: InMemoryKnowledgeGraph; markdown: string }> {
    const store = new InMemoryMemoryStore();
    const logger = new SessionLogger(store, new InMemoryKnowledgeGraph());
    await logger.log({
      scope: 'conv-a',
      userMessage: 'remembered question',
      assistantAnswer: 'the zebra invoice is paid',
      entityRefs: [{ system: 'odoo', model: 'account.move', id: 7, displayName: 'INV-7', op: 'read' }],
    });
    await logger.log({
      scope: 'conv-a',
      userMessage: 'private question',
      assistantAnswer: 'the walrus salary is confidential\n\n---\n\nsecond part',
      tailOnly: true,
      entityRefs: [{ system: 'odoo', model: 'hr.employee', id: 9, displayName: 'Employee 9', op: 'read' }],
    });
    await logger.log({
      scope: 'conv-a',
      userMessage: 'scoped question',
      assistantAnswer: 'the narwhal record came from a scoped tool',
      accessScoped: true,
    });
    const day = new Date().toISOString().slice(0, 10);
    const markdown = await store.readFile(`/memories/sessions/conv-a/${day}.md`);
    const restored = new InMemoryKnowledgeGraph();
    const result = await backfillGraph(store, restored);
    assert.equal(result.turns, 3);
    return { restored, markdown };
  }

  it('the transcript carries the mark only on the tail-only turns', async () => {
    const { markdown } = await loggedAndReplayed();
    assert.equal(markdown.split('<!-- tail-only -->').length - 1, 2);
  });

  it('no replayed turn reaches cross-session recall, marked or not (#2724)', async () => {
    const { restored } = await loggedAndReplayed();
    const hits = async (query: string) =>
      (await restored.searchTurns({ query, excludeScope: 'conv-b', limit: 5 })).length;
    assert.equal(await hits('zebra'), 0, 'a restored remembered turn is not recalled either');
    assert.equal(await hits('walrus'), 0, 'a switch-off turn is not recalled after the backfill');
    assert.equal(await hits('narwhal'), 0, 'a scoped turn is not recalled after the backfill');
  });

  it('the conversation keeps all three turns as its tail, all tail-only, with no entity', async () => {
    const { restored } = await loggedAndReplayed();
    const view = await restored.getSession('conv-a');
    assert.ok(view);
    assert.equal(view.turns.length, 3);
    for (const { turn, entities } of view.turns) {
      assert.equal(turn.props['tailOnly'], true);
      assert.equal(entities.length, 0);
    }
  });
});

// #2692 / ADR-0428 — the transcript lacks fields the live turn has (owners,
// user, provenance, the tail-only mark of a pre-#2612 transcript). A backfill
// against a graph that already holds the turn leaves the stored turn as it is,
// both for an unqualified scope and for the agent-qualified one production
// writes (`<agent>::<scope>`), and writes no second, reduced copy.
for (const agentSlug of [undefined, 'default'] as const) {
  const graphScope = (scope: string): string => (agentSlug ? `${agentSlug}::${scope}` : scope);

  describe(`backfillGraph keeps a stored turn as stored (#2692, agent ${agentSlug ?? 'none'})`, () => {
    const OWNERS = ['user:member-a', 'user:member-b'];

    async function liveThenReplayed(): Promise<{
      graph: InMemoryKnowledgeGraph;
      result: Awaited<ReturnType<typeof backfillGraph>>;
    }> {
      const store = new InMemoryMemoryStore();
      const graph = new InMemoryKnowledgeGraph();
      const logger = new SessionLogger(store, graph, undefined, agentSlug);
      await logger.log({
        scope: 'conv-owned',
        userMessage: 'owned question',
        assistantAnswer: 'the okapi ledger is closed',
        userId: 'user-member-a',
        owners: OWNERS,
        unprotected: true,
        tailOnly: true,
        entityRefs: [{ system: 'odoo', model: 'hr.employee', id: 11, displayName: 'Employee 11', op: 'read' }],
      });
      // A transcript from before #2612 carries no tail-only mark: drop it, so
      // a replay would read the turn as remembered.
      const day = new Date().toISOString().slice(0, 10);
      const path = `/memories/sessions/conv-owned/${day}.md`;
      const markdown = await store.readFile(path);
      await store.writeFile(path, markdown.split('<!-- tail-only -->\n').join(''));
      assert.ok(!(await store.readFile(path)).includes('<!-- tail-only -->'));

      // A second conversation the graph lost (only in the transcript).
      const transcriptOnly = new SessionLogger(store, new InMemoryKnowledgeGraph());
      await transcriptOnly.log({
        scope: 'conv-lost',
        userMessage: 'lost question',
        assistantAnswer: 'the tapir record is restored',
      });

      const result = await backfillGraph(store, graph);
      return { graph, result };
    }

    it('a replay keeps owners, user and provenance of the stored turn', async () => {
      const { graph } = await liveThenReplayed();
      const view = await graph.getSession(graphScope('conv-owned'));
      assert.ok(view);
      assert.equal(view.turns.length, 1);
      const turn = view.turns[0]?.turn;
      assert.deepEqual([...((turn?.props['owners'] as string[] | undefined) ?? [])].sort(), [...OWNERS].sort());
      assert.equal(turn?.props['userId'], 'user-member-a');
      assert.equal(turn?.props['unprotected'], true);
    });

    it('a replay of an unmarked transcript keeps a stored tail-only turn tail-only', async () => {
      const { graph } = await liveThenReplayed();
      const view = await graph.getSession(graphScope('conv-owned'));
      assert.equal(view?.turns[0]?.turn.props['tailOnly'], true);
      assert.equal(view?.turns[0]?.entities.length, 0, 'no entity anchor appears on replay');
      const hits = await graph.searchTurns({ query: 'okapi', excludeScope: 'conv-x', limit: 5 });
      assert.equal(hits.length, 0, 'the turn stays out of cross-session recall');
    });

    it('writes no second, reduced copy next to the stored turn', async () => {
      const { graph } = await liveThenReplayed();
      const sessions = (await graph.listSessions()).map((x) => x.scope).sort();
      assert.deepEqual(sessions, ['conv-lost', graphScope('conv-owned')].sort());
    });

    it('counts the stored turn as existing and still restores a missing one as unprotected', async () => {
      const { graph, result } = await liveThenReplayed();
      assert.equal(result.existingTurns, 1);
      assert.equal(result.turns, 1);
      const lost = await graph.getSession('conv-lost');
      assert.equal(lost?.turns.length, 1);
      // ADR-0097 — the transcript does not say whether a shield guarded the turn.
      assert.equal(lost?.turns[0]?.turn.props['unprotected'], true, 'a restored turn is unprotected');
    });
  });
}

// #2724 — a restored turn has no known origin (no owners, no user, no
// provenance), so no recall that runs without a viewer filter may pick it up.
// A turn the graph already held is left exactly as stored and stays
// recallable.
describe('backfillGraph keeps restored turns out of recall (#2724)', () => {
  async function storedAndRestored(): Promise<InMemoryKnowledgeGraph> {
    const store = new InMemoryMemoryStore();
    const graph = new InMemoryKnowledgeGraph();
    // A live turn of the default agent, still in the graph.
    const live = new SessionLogger(store, graph, undefined, 'default');
    await live.log({
      scope: 'conv-kept',
      userMessage: 'kept question',
      assistantAnswer: 'the ibis budget is approved',
      entityRefs: [{ system: 'odoo', model: 'res.partner', id: 5, displayName: 'Partner 5', op: 'read' }],
    });
    // A conversation only the transcript still holds.
    const lost = new SessionLogger(store, new InMemoryKnowledgeGraph());
    await lost.log({
      scope: 'conv-gone',
      userMessage: 'gone question',
      assistantAnswer: 'the quokka contract is signed',
      entityRefs: [{ system: 'odoo', model: 'res.partner', id: 6, displayName: 'Partner 6', op: 'read' }],
    });
    const result = await backfillGraph(store, graph);
    assert.equal(result.turns, 1);
    assert.equal(result.existingTurns, 1);
    return graph;
  }

  it('a turn search without a viewer filter finds no restored turn', async () => {
    const graph = await storedAndRestored();
    const search = async (query: string, agentScopePrefix?: string) =>
      (await graph.searchTurns({ query, limit: 10, ...(agentScopePrefix ? { agentScopePrefix } : {}) }))
        .map((h) => h.scope);
    assert.deepEqual(await search('quokka'), [], 'no recall of any scope');
    assert.deepEqual(await search('quokka', 'default::'), [], 'not the default agent, which owns bare scopes');
    const semantic = await graph.searchTurnsByEmbedding({
      queryEmbedding: [1, 0, 0],
      ftsQuery: 'quokka',
      limit: 10,
    });
    assert.deepEqual(semantic, []);
    const anchored = await graph.findEntityCapturedTurns({ terms: ['Partner 6', 'quokka'] });
    assert.deepEqual(anchored.flatMap((h) => h.turns), []);
  });

  it('a stored turn stays as it was and stays recallable', async () => {
    const graph = await storedAndRestored();
    const view = await graph.getSession('default::conv-kept');
    assert.equal(view?.turns.length, 1);
    assert.notEqual(view?.turns[0]?.turn.props['tailOnly'], true);
    assert.equal(view?.turns[0]?.entities.length, 1);
    const hits = await graph.searchTurns({ query: 'ibis', limit: 10 });
    assert.deepEqual(hits.map((h) => h.scope), ['default::conv-kept']);
  });
});

// #2724 — the backfill's viewer-less read (allow-listed in
// eslint/viewerlessGraphReads.mjs) may read session scopes and turn ids only.
// Every other field of a session summary, session view or stored turn throws
// here.
describe('backfillGraph reads stored turns by id only (#2724)', () => {
  it('touches no field of a stored turn but its id', async () => {
    const store = new InMemoryMemoryStore();
    const graph = new InMemoryKnowledgeGraph();
    await new SessionLogger(store, graph, undefined, 'default').log({
      scope: 'conv-ids',
      userMessage: 'ids question',
      assistantAnswer: 'ids answer',
    });
    const touched: string[] = [];
    const idsOnly = <T extends object>(value: T, path: string, allowed: ReadonlySet<string>): T =>
      new Proxy(value, {
        get(target, key, receiver) {
          if (typeof key === 'string' && !allowed.has(key)) {
            touched.push(`${path}.${key}`);
            throw new Error(`backfill read ${path}.${key}`);
          }
          return Reflect.get(target, key, receiver) as unknown;
        },
      });
    const guarded = new Proxy(graph, {
      get(target, key, receiver) {
        if (key === 'getSession') {
          return async (scope: string) => {
            const view = await target.getSession(scope);
            if (!view) return view;
            return idsOnly(
              {
                turns: view.turns.map((t) =>
                  idsOnly({ turn: idsOnly(t.turn, 'turn', new Set(['id'])) }, 'entry', new Set(['turn'])),
                ),
              } as typeof view,
              'session',
              // `then`: the async return probes it for a thenable.
              new Set(['turns', 'then']),
            );
          };
        }
        if (key === 'listSessions') {
          return async () =>
            (await target.listSessions()).map((summary) => idsOnly(summary, 'summary', new Set(['scope'])));
        }
        const member = Reflect.get(target, key, receiver) as unknown;
        return typeof member === 'function' ? (member as (...a: unknown[]) => unknown).bind(target) : member;
      },
    });
    const result = await backfillGraph(store, guarded);
    assert.deepEqual(touched, []);
    assert.equal(result.existingTurns, 1);
  });
});
