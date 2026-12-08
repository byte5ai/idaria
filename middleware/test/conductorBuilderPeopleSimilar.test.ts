import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { OrchestratorRegistry } from '@idaria/orchestrator';
import type { WorkflowGraph } from '@idaria/conductor-core';

import { ConductorBuilderAgent, replyLanguage } from '../src/conductor/builderAgent.js';
import { collectPersonSuggestions, nameSimilarity, type ConductorPeopleSearch } from '../src/conductor/builderPeople.js';
import type { TemplateSummary } from '../src/conductor/templateCatalog.js';

// Live finding 2026-12-08: the operator wrote "Henrike Quasst", the directory knows
// "Henrike Quast". The builder proposed the receipts template and the name was lost
// (people slots were dropped from the proposal), and a misspelt surname found nobody
// anyway. Now the builder passes the name on, the kernel searches per name part when
// the whole name finds nobody, marks close names `similar` and asks; the slot itself
// stays empty until the operator picks (ADR 0252).

interface Person {
  principalRef: string;
  displayName: string;
  channelType: string;
  email?: string;
}

const DIRECTORY: Person[] = [
  { principalRef: 'henrike.quast@example.com', displayName: 'Henrike Quast', channelType: 'teams', email: 'henrike.quast@example.com' },
  { principalRef: 'henrike.ohm@example.com', displayName: 'Henrike Ohm', channelType: 'teams' },
  { principalRef: 'ole.quast@example.com', displayName: 'Ole Quast', channelType: 'teams' },
  { principalRef: 'anna.schmidt@example.com', displayName: 'Anna Schmidt', channelType: 'teams' },
  { principalRef: 'anna.schmitt@example.com', displayName: 'Anna Schmitt', channelType: 'teams' },
];

/** Word-prefix search like the Teams directory: every query word must start a word of the name. */
function directorySearch(people: Person[] = DIRECTORY, partial = false): { search: ConductorPeopleSearch; queries: string[] } {
  const queries: string[] = [];
  const search: ConductorPeopleSearch = async (query, opts) => {
    queries.push(query);
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = people.filter((p) => {
      const nameWords = p.displayName.toLowerCase().split(/\s+/);
      return words.every((w) => nameWords.some((n) => n.startsWith(w)));
    });
    return { people: hits.slice(0, opts.limit), partial };
  };
  return { search, queries };
}

function humanStepGraph(name: string): WorkflowGraph {
  return {
    entryStepId: 'escalate',
    steps: [{ id: 'escalate', kind: 'human', human: { principal: { kind: 'user', ref: name }, channel: 'teams', message: 'x' } }],
    transitions: [],
  };
}

describe('nameSimilarity', () => {
  it('is close for a one-letter slip and far for another person', () => {
    assert.ok(nameSimilarity('Henrike Quasst', 'Henrike Quast') >= 0.8);
    assert.ok(nameSimilarity('Henrike Quasst', 'Ole Quast') < 0.7);
    assert.equal(nameSimilarity('Henrike Quäst', 'henrike  quast'), 1);
  });
});

describe('collectPersonSuggestions — similar names', () => {
  it('"Quasst" → "Henrike Quast", marked similar, other part-hits dropped', async () => {
    const { search, queries } = directorySearch();
    const [s] = await collectPersonSuggestions(humanStepGraph('Henrike Quasst'), search);
    assert.deepEqual(queries, ['Henrike Quasst', 'Henrike', 'Quasst']);
    assert.deepEqual(s?.candidates.map((c) => [c.displayName, c.similar]), [['Henrike Quast', true]]);
  });

  it('a name found as written keeps its candidates unmarked and searches once', async () => {
    const { search, queries } = directorySearch();
    const [s] = await collectPersonSuggestions(humanStepGraph('Henrike Quast'), search);
    assert.deepEqual(queries, ['Henrike Quast']);
    assert.deepEqual(s?.candidates.map((c) => [c.displayName, c.similar]), [['Henrike Quast', undefined]]);
  });

  it('several close names come back closest first', async () => {
    const { search } = directorySearch();
    const [s] = await collectPersonSuggestions(humanStepGraph('Anna Schmiedt'), search);
    assert.deepEqual(s?.candidates.map((c) => c.displayName).sort(), ['Anna Schmidt', 'Anna Schmitt']);
    assert.ok(s?.candidates.every((c) => c.similar === true));
  });

  it('nobody close: no candidates', async () => {
    const { search } = directorySearch();
    const [s] = await collectPersonSuggestions(humanStepGraph('Karl Unbekannt'), search);
    assert.deepEqual(s?.candidates, []);
  });
});

// ── through a builder turn ─────────────────────────────────────────────────

function stubRegistry(reply: unknown): OrchestratorRegistry {
  return {
    instanceDefaultSlug: () => 'assistant',
    get: () => ({ built: { bundle: { agent: { chat: async () => ({ text: JSON.stringify(reply) }) } } } }),
  } as unknown as OrchestratorRegistry;
}

const receiptsTemplate: TemplateSummary = {
  id: 'pleo-receipts',
  name: 'Belege nachfordern (Pleo)',
  description: 'x',
  useCase: 'escalation',
  defaultSlug: 'pleo-receipts',
  graph: {
    entryStepId: 's1',
    steps: [{ id: 's1', kind: 'human', human: { principal: { kind: 'user', ref: 'slot:person:escalation' }, channel: 'teams', message: 'x' } }],
    transitions: [],
    triggers: [{ id: 'tr', kind: 'manual' }],
  },
  slots: { people: [{ key: 'escalation', label: 'Eskalation an' }] },
  version: 1,
  latestVersion: 1,
  source: 'bundled',
} as unknown as TemplateSummary;

function builder(reply: unknown, search: ConductorPeopleSearch): ConductorBuilderAgent {
  return new ConductorBuilderAgent({
    getRegistry: () => stubRegistry(reply),
    templateCatalog: { list: async () => [receiptsTemplate] },
    templateKnownRefs: () => ({}),
    searchPeople: search,
  });
}

const empty: WorkflowGraph = { entryStepId: '', steps: [], transitions: [], triggers: [] };

describe('ConductorBuilderAgent — a person named for a template slot', () => {
  const proposal = (people: unknown) => ({
    reply: 'Dafür gibt es die Vorlage „Belege nachfordern (Pleo)“.',
    patches: [],
    templateProposals: [{ templateId: 'pleo-receipts', version: 1, reason: 'passt', prefill: { people: { escalation: 'x@y.z' } }, people }],
  });

  it('passes the name on, finds "Henrike Quast" as similar and asks — the slot stays empty', async () => {
    const { search } = directorySearch();
    const res = await builder(proposal({ escalation: 'Henrike Quasst' }), search).runTurn({
      graph: empty,
      message: 'Erinnere Mitarbeitende an fehlende Pleo-Belege nach 48 Stunden, nach 7 Tagen an Henrike Quasst eskalieren.',
    });
    const p = res.templateProposals?.[0];
    assert.deepEqual(p?.personNames, { escalation: 'Henrike Quasst' });
    assert.deepEqual(p?.prefill, {}, 'never a people mapping (ADR 0252)');
    assert.deepEqual(res.templatePersonSuggestions?.map((s) => [s.slotKey, s.query, s.candidates.map((c) => [c.displayName, c.similar])]), [
      ['escalation', 'Henrike Quasst', [['Henrike Quast', true]]],
    ]);
    assert.match(res.reply, /Meinst du „Henrike Quast“\?/);
  });

  it('no match: says so instead of pretending', async () => {
    const { search } = directorySearch();
    const res = await builder(proposal({ escalation: 'Karl Unbekannt' }), search).runTurn({ graph: empty, message: 'Eskalation an Karl Unbekannt bitte', locale: 'de' });
    assert.deepEqual(res.templatePersonSuggestions?.[0]?.candidates, []);
    assert.match(res.reply, /„Karl Unbekannt“ finde ich nicht im Verzeichnis/);
  });

  it('several candidates: asks with all of them', async () => {
    const { search } = directorySearch();
    const res = await builder(proposal({ escalation: 'Anna Schmiedt' }), search).runTurn({ graph: empty, message: 'escalate to Anna Schmiedt', locale: 'en' });
    assert.match(res.reply, /Did you mean "Anna Schmi[dt]t" or "Anna Schmi[dt]t"\?/);
  });

  it('an exact match asks nothing', async () => {
    const { search } = directorySearch();
    const res = await builder(proposal({ escalation: 'Henrike Quast' }), search).runTurn({ graph: empty, message: 'an Henrike Quast' });
    assert.equal(res.reply, 'Dafür gibt es die Vorlage „Belege nachfordern (Pleo)“.');
    assert.equal(res.templatePersonSuggestions?.[0]?.candidates[0]?.similar, undefined);
  });

  it('a directory that did not answer fully proves nothing: no "not found" claim', async () => {
    const { search } = directorySearch([], true);
    const res = await builder(proposal({ escalation: 'Henrike Quasst' }), search).runTurn({ graph: empty, message: 'an Henrike Quasst' });
    assert.equal(res.reply, 'Dafür gibt es die Vorlage „Belege nachfordern (Pleo)“.');
  });

  it('drops names for undeclared slots, addresses and ids', async () => {
    const { search } = directorySearch();
    const res = await builder(proposal({ escalation: 'henrike@example.com', other: 'Henrike Quast' }), search).runTurn({ graph: empty, message: 'x' });
    assert.equal(res.templateProposals?.[0]?.personNames, undefined);
    assert.equal(res.templatePersonSuggestions, undefined);
  });
});

describe('replyLanguage', () => {
  it('prefers the UI locale, else guesses German from the message', () => {
    assert.equal(replyLanguage('de-DE', 'please'), 'de');
    assert.equal(replyLanguage('en', 'bitte'), 'en');
    assert.equal(replyLanguage(undefined, 'nach 7 Tagen an Henrike eskalieren'), 'de');
    assert.equal(replyLanguage(undefined, 'escalate after seven days'), 'en');
  });
});
