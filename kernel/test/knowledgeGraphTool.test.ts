import { describe, it, before } from 'node:test';
import { strict as assert } from 'node:assert';
import { InMemoryKnowledgeGraph } from '@idaria/knowledge-graph-inmemory';
import { citedRefs } from '../packages/harness-fact-check/src/citationMarkers.js';
import { KnowledgeGraphTool, knowledgeGraphToolSpec, turnContext } from '@idaria/orchestrator';
import { knowledgeGraphRefsIn } from '../packages/harness-agent-runtime/src/knowledgeGraphRefs.js';

async function seed(): Promise<InMemoryKnowledgeGraph> {
  const g = new InMemoryKnowledgeGraph();
  await g.ingestTurn({
    scope: 'talk-a',
    time: '2026-04-18T09:00:00.000Z',
    userMessage: 'Wer ist Anna?',
    assistantAnswer: 'Eine Mitarbeiterin.',
    entityRefs: [
      { system: 'odoo', model: 'hr.employee', id: 42, displayName: 'Anna Müller', op: 'read' },
    ],
  });
  await g.ingestTurn({
    scope: 'talk-a',
    time: '2026-04-18T09:05:00.000Z',
    userMessage: 'Und der Vertrag?',
    assistantAnswer: 'Der aktuelle Vertrag läuft …',
    entityRefs: [
      { system: 'odoo', model: 'hr.contract', id: 99, displayName: 'Contract Anna', op: 'read' },
      { system: 'odoo', model: 'hr.employee', id: 42, displayName: 'Anna Müller', op: 'read' },
    ],
  });
  await g.ingestTurn({
    scope: 'talk-b',
    time: '2026-04-18T10:00:00.000Z',
    userMessage: 'Playbook für Onboarding?',
    assistantAnswer: 'Siehe Wiki.',
    entityRefs: [
      { system: 'confluence', model: 'confluence.page', id: '100', displayName: 'Onboarding', op: 'read' },
    ],
  });
  return g;
}

describe('KnowledgeGraphTool', () => {
  let tool: KnowledgeGraphTool;
  before(async () => {
    tool = new KnowledgeGraphTool(await seed());
  });

  it('rejects inputs with an unknown query type', async () => {
    const out = await tool.handle({ query: 'what' });
    assert.match(out, /Error: invalid/);
  });

  it('stats returns node + edge counts', async () => {
    const out = await tool.handle({ query: 'stats' });
    const parsed = JSON.parse(out);
    assert.equal(parsed.byNodeType.Session, 2);
    assert.equal(parsed.byNodeType.Turn, 3);
  });

  it('list_sessions returns sessions most-recent first, limited', async () => {
    const out = await tool.handle({ query: 'list_sessions', limit: 1 });
    const parsed = JSON.parse(out) as { sessions: Array<{ scope: string }> };
    assert.equal(parsed.sessions.length, 1);
    assert.equal(parsed.sessions[0]?.scope, 'talk-b');
  });

  it('find_entity by name_contains matches case-insensitively', async () => {
    const out = await tool.handle({ query: 'find_entity', name_contains: 'anna' });
    const parsed = JSON.parse(out) as {
      entities: Array<{ displayName: string; mentionedInTurns: number; model: string }>;
    };
    assert.ok(parsed.entities.length >= 1);
    const anna = parsed.entities.find((e) => e.displayName === 'Anna Müller');
    assert.ok(anna);
    // Mentioned in two distinct turns (same scope).
    assert.equal(anna.mentionedInTurns, 2);
  });

  it('find_entity filters by model', async () => {
    const out = await tool.handle({
      query: 'find_entity',
      name_contains: 'anna',
      model: 'hr.contract',
    });
    const parsed = JSON.parse(out) as {
      entities: Array<{ model: string }>;
    };
    assert.equal(parsed.entities.length, 1);
    assert.equal(parsed.entities[0]?.model, 'hr.contract');
  });

  it('find_entity requires at least one filter', async () => {
    const out = await tool.handle({ query: 'find_entity' });
    assert.match(out, /requires at least one/);
  });

  it('session_summary returns turns with entities for a known scope', async () => {
    const out = await tool.handle({ query: 'session_summary', scope: 'talk-a' });
    const parsed = JSON.parse(out) as {
      scope: string;
      turns: Array<{ userMessage: string; entities: Array<{ model: string }> }>;
    };
    assert.equal(parsed.scope, 'talk-a');
    assert.equal(parsed.turns.length, 2);
    assert.deepEqual(
      parsed.turns[1]?.entities.map((e) => e.model).sort(),
      ['hr.contract', 'hr.employee'],
    );
  });

  it('session_summary names each turn by its turnId — the source a [ref:…] marker cites', async () => {
    const out = await tool.handle({ query: 'session_summary', scope: 'talk-a' });
    const parsed = JSON.parse(out) as { turns: Array<{ turnId?: string }> };
    assert.deepEqual(
      parsed.turns.map((t) => t.turnId),
      ['turn:talk-a:2026-04-18T09:00:00.000Z', 'turn:talk-a:2026-04-18T09:05:00.000Z'],
    );
  });

  it('session_summary returns {error: not_found} for unknown scope', async () => {
    const out = await tool.handle({ query: 'session_summary', scope: 'nope' });
    const parsed = JSON.parse(out) as { error?: string };
    assert.equal(parsed.error, 'not_found');
  });

  it('session_summary requires a scope arg', async () => {
    const out = await tool.handle({ query: 'session_summary' });
    assert.match(out, /requires `scope`/);
  });

  describe('citation rule', () => {
    const queries: ReadonlyArray<Record<string, unknown>> = [
      { query: 'stats' },
      { query: 'list_sessions' },
      { query: 'find_entity', name_contains: 'anna' },
      { query: 'find_entity', name_contains: 'nobody' },
      { query: 'session_summary', scope: 'talk-a' },
      { query: 'session_summary', scope: 'nope' },
      { query: 'search_turns', text: 'Vertrag' },
      { query: 'search_turns', text: 'Quantenphysik' },
    ];

    it('rides on exactly the results the fact check demands a marker for', async () => {
      let withRule = 0;
      for (const q of queries) {
        const out = await tool.handle(q);
        const parsed = JSON.parse(out) as Record<string, unknown>;
        const demandsMarker = knowledgeGraphRefsIn(out).length > 0;
        assert.equal('citation' in parsed, demandsMarker, JSON.stringify(q));
        if (demandsMarker) withRule++;
      }
      assert.ok(withRule >= 3, 'the seed yields results with citable ids');
    });

    it('comes first and names one of the result\'s own ids in the marker format the check reads', async () => {
      const out = await tool.handle({ query: 'session_summary', scope: 'talk-a' });
      const parsed = JSON.parse(out) as Record<string, unknown>;
      assert.equal(Object.keys(parsed)[0], 'citation');
      const rule = String(parsed['citation']);
      assert.match(rule, /`id`/);
      assert.match(rule, /`turnId`/);
      assert.match(rule, /at least one marker/, 'the rule says what the check demands');
      const examples = citedRefs(rule).filter((ref) => ref !== '<id>');
      assert.equal(examples.length, 1);
      assert.ok(knowledgeGraphRefsIn(out).includes(examples[0]!), 'the example is a real source of this result');
    });

    it('adds no citable id of its own', async () => {
      const out = await tool.handle({ query: 'find_entity', name_contains: 'anna' });
      const parsed = JSON.parse(out) as { entities: Array<{ id: string }> };
      assert.deepEqual(knowledgeGraphRefsIn(out).sort(), parsed.entities.map((e) => e.id).sort());
    });

    it('stays off an error line', async () => {
      const out = await tool.handle({ query: 'find_entity' });
      assert.doesNotMatch(out, /\[ref:/);
    });

    it('the tool description points the model at the field', () => {
      assert.match(knowledgeGraphToolSpec.description, /`citation` field/);
    });
  });
});

describe('KnowledgeGraphTool turn times (MEM-61)', () => {
  let tool: KnowledgeGraphTool;
  before(async () => {
    tool = new KnowledgeGraphTool(await seed());
  });
  const inZone = (zone: string, input: unknown): Promise<string> =>
    turnContext.run({ turnId: 't-zone', turnDate: '2026-04-18', turnTimeZone: zone }, () => tool.handle(input));

  it('names every turn time in the turn zone, never as bare UTC', async () => {
    const zone = 'America/New_York';
    const summary = JSON.parse(await inZone(zone, { query: 'session_summary', scope: 'talk-a' })) as {
      turns: Array<{ turnId: string; time: string }>;
    };
    assert.deepEqual(
      summary.turns.map((t) => t.time),
      ['2026-04-18 05:00 (America/New_York)', '2026-04-18 05:05 (America/New_York)'],
    );
    // The citable id keeps the stored UTC instant.
    assert.equal(summary.turns[0]?.turnId, 'turn:talk-a:2026-04-18T09:00:00.000Z');

    const sessions = JSON.parse(await inZone(zone, { query: 'list_sessions' })) as {
      sessions: Array<{ scope: string; firstAt: string; lastAt: string }>;
    };
    const a = sessions.sessions.find((s) => s.scope.endsWith('talk-a'));
    assert.equal(a?.firstAt, '2026-04-18 05:00 (America/New_York)');
    assert.equal(a?.lastAt, '2026-04-18 05:05 (America/New_York)');

    const entities = JSON.parse(await inZone(zone, { query: 'find_entity', name_contains: 'anna müller' })) as {
      entities: Array<{ lastMentionedAt: string }>;
    };
    assert.equal(entities.entities[0]?.lastMentionedAt, '2026-04-18 05:05 (America/New_York)');

    const hits = JSON.parse(await inZone(zone, { query: 'search_turns', text: 'Onboarding' })) as {
      hits: Array<{ time: string }>;
    };
    assert.ok(hits.hits.length > 0, 'search_turns found no turn to check');
    for (const hit of hits.hits) assert.match(hit.time, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} \(America\/New_York\)$/);
  });
});

describe('#1956 — turn hits show the answer without the runtime notes', () => {
  // A turn whose answer was a rendered table: the provenance note in front,
  // longer than the 480-character excerpt, and an attachment digest behind.
  const provenance = [
    '<!-- agent-runtime:rendered_table',
    ...Array.from({ length: 8 }, (_, i) => `  - Table provenance (no values): source tool query_knowledge_graph, step ${String(i)}, rows=2`),
    '-->',
  ].join('\n');
  const answer = 'Projekt Kranich: Budget 48.000 Euro, Abnahme am 15. Januar 2027.';
  const digest = '<!-- agent-runtime:rendered_attachments\n  - kind=file producer=office name="x.xlsx" bytes=10\n-->';

  let tool: KnowledgeGraphTool;
  before(async () => {
    const g = new InMemoryKnowledgeGraph();
    await g.ingestTurn({
      scope: 'talk-kranich',
      time: '2026-12-16T09:00:00.000Z',
      userMessage: 'Was weißt du über Projekt Kranich?',
      assistantAnswer: `${provenance}\n${answer}\n${digest}`,
      entityRefs: [],
    });
    tool = new KnowledgeGraphTool(g);
  });

  it('search_turns returns the answer, not the provenance note', async () => {
    const out = JSON.parse(await tool.handle({ query: 'search_turns', text: 'Kranich' })) as {
      hits: Array<{ assistantAnswer: string }>;
    };
    assert.equal(out.hits.length, 1);
    assert.equal(out.hits[0]?.assistantAnswer, answer);
  });

  it('session_summary returns the answer, not the notes', async () => {
    const out = JSON.parse(await tool.handle({ query: 'session_summary', scope: 'talk-kranich' })) as {
      turns: Array<{ assistantAnswer: string }>;
    };
    assert.equal(out.turns[0]?.assistantAnswer, answer);
  });
});
