import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { WorkflowGraph } from '@idaria/conductor-core';
import { WORKFLOW_ACTION_RESULT_KIND, type WorkflowActionResult } from '@idaria/plugin-api';

import { applyGraphPatches } from '../src/conductor/graphPatch.js';
import { ActionResultInvalidError, RealStepEffects } from '../src/conductor/realStepEffects.js';
import { actionRunError } from '../src/conductor/runError.js';
import type { RunStepTypedResult } from '../src/conductor/runStore.js';
import { itemsPage, pageTypedResults } from '../src/conductor/typedResultPage.js';
import { createWorkflowResultPurge } from '../src/conductor/typedResultPurge.js';
import { ConductorRunExecutor } from '../src/conductor/runExecutor.js';
import type { ActionInvocationOutput } from '../src/conductor/stepEffects.js';
import {
  MAX_ITEMS,
  MAX_TEXT_LOCALES,
  parseWorkflowActionResult,
  removePersonFromResult,
  removePersonalData,
  summaryCounts,
  type StoredActionResult,
} from '../src/conductor/typedActionResult.js';
import { sweepTypedResultPersonalData } from '../src/conductor/typedResultRetention.js';
import {
  DeterministicActionRegistry,
  deterministicActionOutputSchemas,
} from '../src/platform/deterministicActionRegistry.js';

// ADR 0417 — typed workflow action results. A plugin's `structured` value is kept
// with the step row (positions, messages) while the run context gets only the
// counts; person fields leave after the workflow's retention.

const valid: WorkflowActionResult = {
  mode: 'report',
  summary: [
    { key: 'open', label: 'offen', value: 3, tone: 'warning' },
    { key: 'reminded', label: { en: 'would remind', de: 'würde erinnern' }, value: 1 },
  ],
  items: [
    {
      id: 'exp_123',
      subject: 'Lufthansa · 412,30 € · 03.12.2026',
      status: 'reminded',
      statusAt: '2026-12-08T07:00:00Z',
      person: { name: 'Max Muster', email: 'max@example.com' },
      fields: [{ key: 'amount', label: { en: 'Amount', de: 'Betrag' }, value: '412,30 €', kind: 'money' }],
      history: [{ at: '2026-12-05T10:00:00Z', status: 'open', text: 'Ausgabe ohne Beleg erkannt' }],
      link: { label: { en: 'Open in Pleo', de: 'In Pleo öffnen' }, url: 'https://app.pleo.io/expenses/exp_123' },
    },
    { id: 'exp_456', subject: 'Bahn · 89,00 €', status: 'unreachable', reason: 'user_not_found' },
  ],
  messages: [
    {
      id: 'idem-1',
      to: 'Max Muster',
      channel: 'teams',
      agent: 'belegbert',
      at: '2026-12-08T07:00:01Z',
      outcome: 'would_deliver',
      text: 'Hallo Max, für 1 Ausgabe fehlt noch der Beleg.',
      itemIds: ['exp_123'],
    },
  ],
};

describe('parseWorkflowActionResult', () => {
  it('accepts the contract and returns an equal value', () => {
    const parsed = parseWorkflowActionResult(valid);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.ok ? parsed.value : null, valid);
  });

  it('drops keys the contract does not name (they would outlive the retention)', () => {
    const parsed = parseWorkflowActionResult({
      ...valid,
      extra: 'x',
      items: [{ ...valid.items[0], iban: 'DE00 1234' }],
    });
    assert.equal(parsed.ok, true);
    const value = parsed.ok ? parsed.value : undefined;
    assert.equal('extra' in (value ?? {}), false);
    assert.equal('iban' in (value?.items[0] ?? {}), false);
  });

  it('keeps a plain string label and a locale map label as they are', () => {
    const parsed = parseWorkflowActionResult({
      summary: [
        { key: 'open', label: 'open', value: 1 },
        { key: 'reminded', label: { en: 'reminded', de: 'erinnert', 'pt-BR': 'lembrado' }, value: 2 },
      ],
      items: [],
    });
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.ok ? parsed.value.summary.map((entry) => entry.label) : null, [
      'open',
      { en: 'reminded', de: 'erinnert', 'pt-BR': 'lembrado' },
    ]);
  });

  it('names no locale key or text of a rejected label map', () => {
    const parsed = parseWorkflowActionResult({
      summary: [{ key: 'a', label: { en: 'open', 'max@example.com': 'Max Muster' }, value: 1 }],
      items: [],
    });
    assert.equal(parsed.ok, false);
    const problem = parsed.ok ? '' : parsed.problem;
    assert.equal(problem.includes('max@example.com'), false);
    assert.equal(problem.includes('Max Muster'), false);
  });

  it('names no locale key of a well-formed key whose text is invalid', () => {
    const parsed = parseWorkflowActionResult({
      summary: [{ key: 'a', label: { en: 'open', 'de-CH': ' ' }, value: 1 }],
      items: [],
    });
    assert.equal(parsed.ok, false);
    assert.equal(parsed.ok ? '' : parsed.problem.includes('de-CH'), false);
  });

  it('takes exactly the most locales a label may carry', () => {
    const label = Object.fromEntries([['en', 'open'], ...Array.from({ length: MAX_TEXT_LOCALES - 1 }, (_, i) => [`x${String.fromCharCode(97 + i)}`, 'y'])]);
    assert.equal(parseWorkflowActionResult({ summary: [{ key: 'a', label, value: 1 }], items: [] }).ok, true);
  });

  it('rejects a map whose en is not enumerable', () => {
    const label = Object.defineProperty({ de: 'offen' }, 'en', { value: 'open', enumerable: false });
    assert.equal(parseWorkflowActionResult({ summary: [{ key: 'a', label, value: 1 }], items: [] }).ok, false);
  });

  it('names no summary key in a duplicate-key problem', () => {
    const parsed = parseWorkflowActionResult({
      summary: [{ key: 'max_muster', label: 'A', value: 1 }, { key: 'max_muster', label: 'B', value: 2 }],
      items: [],
    });
    assert.equal(parsed.ok, false);
    assert.equal(parsed.ok ? '' : parsed.problem.includes('max_muster'), false);
  });

  it('takes language, script and region tags and nothing longer', () => {
    for (const locale of ['de', 'pt-BR', 'zh-Hant-TW', 'es-419', 'gsw']) {
      const parsed = parseWorkflowActionResult({ summary: [{ key: 'a', label: { en: 'open', [locale]: 'x' }, value: 1 }], items: [] });
      assert.equal(parsed.ok, true, locale);
    }
    for (const locale of ['en-DE89-37040044-05320130-00', 'pt-br', 'de-CH-x-private', 'EN']) {
      const parsed = parseWorkflowActionResult({ summary: [{ key: 'a', label: { en: 'open', [locale]: 'x' }, value: 1 }], items: [] });
      assert.equal(parsed.ok, false, locale);
    }
  });

  const rejects: Array<[string, unknown]> = [
    ['a non-object', 'nope'],
    ['a missing summary', { items: [] }],
    ['an unknown status', { summary: [], items: [{ id: 'a', subject: 's', status: 'offen' }] }],
    ['unreachable without reason', { summary: [], items: [{ id: 'a', subject: 's', status: 'unreachable' }] }],
    ['a duplicate summary key', { summary: [{ key: 'a', label: 'A', value: 1 }, { key: 'a', label: 'B', value: 2 }], items: [] }],
    ['a negative count', { summary: [{ key: 'a', label: 'A', value: -1 }], items: [] }],
    ['a non-snake summary key', { summary: [{ key: 'Offen', label: 'A', value: 1 }], items: [] }],
    ['a javascript: link', { summary: [], items: [{ id: 'a', subject: 's', status: 'open', link: { label: 'x', url: 'javascript:alert(1)' } }] }],
    ['an unknown message outcome', { summary: [], items: [], messages: [{ to: 'x', channel: 'teams', at: '2026-12-08T07:00:00Z', outcome: 'sent' }] }],
    ['a bad instant', { summary: [], items: [{ id: 'a', subject: 's', status: 'open', statusAt: 'gestern' }] }],
    ['an empty subject', { summary: [], items: [{ id: 'a', subject: ' ', status: 'open' }] }],
    ['a label map without en', { summary: [{ key: 'a', label: { de: 'offen' }, value: 1 }], items: [] }],
    ['a label map with an empty locale', { summary: [{ key: 'a', label: { en: 'open', de: ' ' }, value: 1 }], items: [] }],
    ['a label map with a non-string entry', { summary: [{ key: 'a', label: { en: 'open', de: 3 }, value: 1 }], items: [] }],
    ['a label map with a key that is no language tag', { summary: [{ key: 'a', label: { en: 'open', 'max@example.com': 'x' }, value: 1 }], items: [] }],
    ['a label map with a too long entry', { summary: [{ key: 'a', label: { en: 'open', de: 'x'.repeat(121) }, value: 1 }], items: [] }],
    ['a label map with too many locales', { summary: [{ key: 'a', label: Object.fromEntries([['en', 'open'], ...Array.from({ length: MAX_TEXT_LOCALES }, (_, i) => [`x${String.fromCharCode(97 + i)}`, 'y'])]), value: 1 }], items: [] }],
    ['a field label map without en', { summary: [], items: [{ id: 'a', subject: 's', status: 'open', fields: [{ key: 'amount', label: { de: 'Betrag' }, value: '1 €' }] }] }],
    ['a link label map with a key that is no language tag', { summary: [], items: [{ id: 'a', subject: 's', status: 'open', link: { label: { en: 'Open', 'Max Muster': 'x' }, url: 'https://example.com' } }] }],
    ['a label map with an empty en', { summary: [{ key: 'a', label: { en: ' ', de: 'offen' }, value: 1 }], items: [] }],
    ['a null label', { summary: [{ key: 'a', label: null, value: 1 }], items: [] }],
    ['a __proto__ locale key', { summary: [{ key: 'a', label: JSON.parse('{"en":"open","__proto__":"x"}') as unknown, value: 1 }], items: [] }],
    ['a label that is an array', { summary: [{ key: 'a', label: ['open'], value: 1 }], items: [] }],
    ['too many items', { summary: [], items: Array.from({ length: MAX_ITEMS + 1 }, (_, i) => ({ id: String(i), subject: 's', status: 'open' })) }],
  ];
  for (const [name, input] of rejects) {
    it(`rejects ${name}`, () => {
      const parsed = parseWorkflowActionResult(input);
      assert.equal(parsed.ok, false);
    });
  }
});

describe('removePersonalData', () => {
  const stripped = removePersonalData(valid);

  it('keeps mode, summary and every status', () => {
    assert.equal(stripped.mode, 'report');
    assert.deepEqual(stripped.summary, valid.summary);
    assert.deepEqual(stripped.items.map((i) => i.status), ['reminded', 'unreachable']);
    assert.equal(stripped.items[1]?.reason, 'user_not_found');
    assert.deepEqual(stripped.items[0]?.history, [{ at: '2026-12-05T10:00:00Z', status: 'open' }]);
    assert.equal(stripped.messages?.[0]?.outcome, 'would_deliver');
  });

  it('removes every person field and replaces ids by position numbers', () => {
    const json = JSON.stringify(stripped);
    for (const secret of ['Max', 'max@example.com', 'Lufthansa', '412,30', 'exp_123', 'pleo.io', 'idem-1', 'Hallo']) {
      assert.equal(json.includes(secret), false, `still contains ${secret}`);
    }
    assert.deepEqual(stripped.items.map((i) => i.id), ['1', '2']);
  });

  it('is idempotent and still a valid result', () => {
    assert.deepEqual(removePersonalData(stripped), stripped);
  });
});

describe('deterministic-action output schema (manifest)', () => {
  const manifest = {
    capabilities: [
      { id: 'pleo_read', deterministic_action: true, output_schema: WORKFLOW_ACTION_RESULT_KIND },
      { id: 'pleo_plain', deterministic_action: true },
      { id: 'not_an_action', output_schema: WORKFLOW_ACTION_RESULT_KIND },
    ],
  };

  it('reads output_schema only from deterministic actions', () => {
    assert.deepEqual(deterministicActionOutputSchemas(manifest), { pleo_read: WORKFLOW_ACTION_RESULT_KIND });
  });

  it('the registry answers per tool and forgets on unregister', () => {
    const registry = new DeterministicActionRegistry();
    registry.register('p1', ['pleo_read', 'pleo_plain'], { pleo_read: WORKFLOW_ACTION_RESULT_KIND, foreign: 'x' });
    assert.equal(registry.outputSchema('pleo_read'), WORKFLOW_ACTION_RESULT_KIND);
    assert.equal(registry.outputSchema('pleo_plain'), undefined);
    assert.equal(registry.outputSchema('foreign'), undefined, 'a schema never widens the action set');
    registry.unregister('p1');
    assert.equal(registry.outputSchema('pleo_read'), undefined);
  });
});

const step = { id: 'read', kind: 'action' as const, actionId: 'pleo_read' };
const meta = { runId: 'run1' };

function effects(out: ActionInvocationOutput, declared?: string) {
  return new RealStepEffects({
    getRegistry: () => undefined,
    invokeAction: async () => out,
    ...(declared ? { actionOutputSchema: () => declared } : {}),
  });
}

describe('RealStepEffects.runActionStep — typed results', () => {
  const structured = { kind: WORKFLOW_ACTION_RESULT_KIND, data: valid };

  it('a declared action puts counts and mode into the result, positions into typedResult', async () => {
    const exec = await effects({ text: '{"batchId":"b1"}', structured }, WORKFLOW_ACTION_RESULT_KIND).runActionStep(step, {}, meta);
    assert.deepEqual(exec.result, {
      text: '{"batchId":"b1"}',
      data: { batchId: 'b1' },
      counts: { open: 3, reminded: 1 },
      mode: 'report',
    });
    assert.deepEqual(exec.typedResult, { kind: WORKFLOW_ACTION_RESULT_KIND, data: valid });
    assert.equal(JSON.stringify(exec.result).includes('Max'), false, 'no person data in the run context');
  });

  it('an undeclared action ignores structured, as before', async () => {
    const exec = await effects({ text: 'ok', structured }).runActionStep(step, {}, meta);
    assert.deepEqual(exec.result, { text: 'ok', data: 'ok' });
    assert.equal(exec.typedResult, undefined);
  });

  it('a plain string result still works', async () => {
    const exec = await effects('{"a":1}').runActionStep(step, {}, meta);
    assert.deepEqual(exec.result, { text: '{"a":1}', data: { a: 1 } });
  });

  it('a declared action without structured fails its step', async () => {
    await assert.rejects(effects('ok', WORKFLOW_ACTION_RESULT_KIND).runActionStep(step, {}, meta), /no structured result/);
  });

  it('a declared action with an invalid result fails its step', async () => {
    const bad = { kind: WORKFLOW_ACTION_RESULT_KIND, data: { summary: [], items: [{ id: 'a', subject: 's', status: 'offen' }] } };
    await assert.rejects(
      effects({ text: 'ok', structured: bad }, WORKFLOW_ACTION_RESULT_KIND).runActionStep(step, {}, meta),
      /invalid workflowActionResult@1 result: items\[0\]\.status/,
    );
  });

  it('an unknown declared schema fails its step', async () => {
    await assert.rejects(effects({ text: 'ok', structured }, 'other@9').runActionStep(step, {}, meta), /does not know/);
  });
});

describe('ConductorRunExecutor — typed result reaches the step row with the retention', () => {
  const graph: WorkflowGraph = {
    entryStepId: 'read',
    steps: [{ ...step, label: 'Offene Belege lesen', phase: 'lesen' }],
    transitions: [],
    phases: [{ id: 'lesen', label: 'Lesen' }],
    retention: { personalDataDays: 30 },
  };

  it('passes result and personalDataDays to recordStepAndAdvance and keeps positions out of the context', async () => {
    const recorded: Array<Record<string, unknown>> = [];
    const run: Record<string, unknown> = {
      id: 'run1', workflowVersionId: 'v1', status: 'running', currentStepId: 'read', context: {},
      triggerKind: 'manual', triggerSource: null, isDryRun: false, startedAt: new Date(0), endedAt: null,
      cancelRequestedBy: null, cancelRequestedAt: null,
    };
    const executor = new ConductorRunExecutor({
      workflowStore: {
        getBySlug: async () => ({ id: 'w1', slug: 'pleo', status: 'enabled', activeVersionId: 'v1' }),
        getVersion: async () => ({ id: 'v1', workflowId: 'w1', version: 1, graph }),
      } as never,
      runStore: {
        create: async () => run,
        get: async () => run,
        acquireLease: async () => undefined,
        stepsForRun: async () => recorded,
        isCancelRequested: async () => false,
        recordStepAndAdvance: async (input: Record<string, unknown>) => {
          recorded.push(input);
          run.status = input.status;
          run.context = input.context;
        },
      } as never,
      awaitStore: { create: async () => ({ id: 'aw1' }), get: async () => null, close: async () => true } as never,
      effects: effects({ text: '{"batchId":"b1"}', structured: { kind: WORKFLOW_ACTION_RESULT_KIND, data: valid } }, WORKFLOW_ACTION_RESULT_KIND),
      resolveRoleHolders: async () => ({ holders: [], partial: false, bySource: [] }),
    });
    const out = await executor.startRun({ slug: 'pleo', payload: {}, awaitCompletion: true });
    assert.equal(out.status, 'completed');
    const row = recorded.find((r) => r.stepId === 'read');
    assert.deepEqual(row?.result, { kind: WORKFLOW_ACTION_RESULT_KIND, data: valid });
    assert.equal(row?.personalDataDays, 30);
    const ctx = run.context as { steps: Record<string, unknown> };
    assert.deepEqual((ctx.steps.read as { counts: unknown }).counts, { open: 3, reminded: 1 });
    assert.equal(JSON.stringify(run.context).includes('Max'), false);
  });
});

describe('sweepTypedResultPersonalData', () => {
  it('strips due rows once and reports how many it changed', async () => {
    const rows = new Map<string, { result: StoredActionResult; removed: boolean }>([
      ['r1', { result: { kind: WORKFLOW_ACTION_RESULT_KIND, data: valid }, removed: false }],
      ['r2', { result: { kind: 'future@2' as never, data: valid }, removed: false }],
    ]);
    const store = {
      personalDataDue: async (limit: number) =>
        [...rows].filter(([, r]) => !r.removed).slice(0, limit).map(([id, r]) => ({ id, result: r.result })),
      storePersonalDataRemoved: async (id: string, result: StoredActionResult) => {
        const row = rows.get(id);
        if (!row || row.removed) return false;
        rows.set(id, { result, removed: true });
        return true;
      },
    };
    assert.equal(await sweepTypedResultPersonalData(store), 2);
    assert.equal(await sweepTypedResultPersonalData(store), 0, 'a second sweep changes nothing');
    assert.deepEqual(rows.get('r1')?.result.data, removePersonalData(valid));
    assert.deepEqual(rows.get('r2')?.result.data, { summary: [], items: [] }, 'an unknown kind loses its data entirely');
  });
});

describe('summaryCounts', () => {
  it('maps summary keys to values', () => {
    assert.deepEqual(summaryCounts(valid), { open: 3, reminded: 1 });
  });
});

describe('graph patch set_phases (ADR 0417)', () => {
  const base: WorkflowGraph = { entryStepId: 's1', steps: [{ id: 's1', kind: 'action', actionId: 'x' }], transitions: [] };

  it('replaces the phase list and an empty list removes it', () => {
    const set = applyGraphPatches(base, [
      { op: 'set_phases', phases: [{ id: 'lesen', label: 'Lesen' }] },
      { op: 'update_step', id: 's1', patch: { label: 'Offene Belege lesen', phase: 'lesen' } },
    ]);
    assert.deepEqual(set.errors, []);
    assert.deepEqual(set.graph.phases, [{ id: 'lesen', label: 'Lesen' }]);
    assert.equal(set.graph.steps[0]?.label, 'Offene Belege lesen');
    const cleared = applyGraphPatches(set.graph, [{ op: 'set_phases', phases: [] }]);
    assert.equal('phases' in cleared.graph, false);
    assert.equal(base.phases, undefined, 'the input graph is not mutated');
  });

  it('update_transition sets a label in place and never changes the id', () => {
    const withEdge: WorkflowGraph = {
      ...base,
      steps: [...base.steps, { id: 's2', kind: 'action', actionId: 'y' }],
      transitions: [{ id: 't1', source: 's1', target: 's2', guard: { op: 'eq', path: 'ctx.weekday', value: 1 } }],
    };
    const out = applyGraphPatches(withEdge, [{ op: 'update_transition', id: 't1', patch: { id: 'other', label: 'montags' } }]);
    assert.deepEqual(out.errors, []);
    assert.equal(out.graph.transitions[0]?.id, 't1');
    assert.equal(out.graph.transitions[0]?.label, 'montags');
    assert.deepEqual(out.graph.transitions[0]?.guard, { op: 'eq', path: 'ctx.weekday', value: 1 });
    const missing = applyGraphPatches(withEdge, [{ op: 'update_transition', id: 'nope', patch: { label: 'x' } }]);
    assert.match(missing.errors[0] ?? '', /not found/);
  });

  it('reports a malformed phase list instead of applying it', () => {
    const bad = applyGraphPatches(base, [{ op: 'set_phases', phases: [{ label: 'ohne id' }] } as never]);
    assert.equal(bad.applied, 0);
    assert.match(bad.errors[0] ?? '', /set_phases/);
  });
});

describe('removePersonFromResult / createWorkflowResultPurge (ADR 0186)', () => {
  const twoPeople: WorkflowActionResult = {
    summary: [{ key: 'open', label: 'offen', value: 2 }],
    items: [
      { id: 'e1', subject: 'Lufthansa', status: 'open', person: { name: 'Max', email: 'Max@Example.com' } },
      { id: 'e2', subject: 'Bahn', status: 'open', person: { name: 'Erika', email: 'erika@example.com' } },
    ],
    messages: [
      { to: 'Max', channel: 'teams', at: '2026-12-08T07:00:00Z', outcome: 'delivered', text: 'Hallo Max', itemIds: ['e1'] },
      { to: 'erika@example.com', channel: 'teams', at: '2026-12-08T07:00:00Z', outcome: 'delivered', text: 'Hallo Erika' },
    ],
  };

  it('strips only the purged person, matched by e-mail without case', () => {
    const out = removePersonFromResult(twoPeople, new Set(['max@example.com']));
    assert.equal(out.positions, 1);
    assert.equal(out.messages, 1, 'the message covering Max’s position');
    const json = JSON.stringify(out.data);
    assert.equal(json.includes('Max'), false);
    assert.equal(json.includes('Lufthansa'), false);
    assert.equal(json.includes('Erika'), true, 'other people stay');
    assert.equal(out.data.items[1]?.id, 'e2');
  });

  it('a message to the address is stripped even without itemIds', () => {
    const out = removePersonFromResult(twoPeople, new Set(['erika@example.com']));
    assert.equal(out.data.messages?.[1]?.to, '');
    assert.equal(out.data.messages?.[0]?.text, 'Hallo Max');
  });

  it('a message to the address is stripped even when no position names the person', () => {
    const escalation: WorkflowActionResult = {
      summary: [],
      items: [{ id: 'e1', subject: 'Lufthansa', status: 'escalated', person: { email: 'max@example.com' } }],
      messages: [{ to: 'Boss@Example.com', channel: 'teams', at: '2026-12-08T07:00:00Z', outcome: 'delivered', text: 'Eskalation: Max', itemIds: ['e1'] }],
    };
    const out = removePersonFromResult(escalation, new Set(['boss@example.com']));
    assert.equal(out.positions, 0);
    assert.equal(out.messages, 1);
    assert.equal(JSON.stringify(out.data).includes('Eskalation'), false);
    assert.equal(out.data.items[0]?.subject, 'Lufthansa', 'the employee’s position stays');
  });

  it('no match changes nothing', () => {
    const out = removePersonFromResult(twoPeople, new Set(['nobody@example.com']));
    assert.equal(out.positions + out.messages, 0);
    assert.equal(out.data, twoPeople);
  });

  it('the purge service writes changed rows back and counts positions and messages', async () => {
    const writes: Array<{ id: string; result: StoredActionResult }> = [];
    const purge = createWorkflowResultPurge({
      countPersonEntries: async (emails) => ({ positions: emails.includes('max@example.com') ? 1 : 0, messages: 0 }),
      resultsWithPerson: async () => [{ id: 'row1', result: { kind: WORKFLOW_ACTION_RESULT_KIND, data: twoPeople } }],
      storePersonRemoved: async (id, _read, next) => {
        writes.push({ id, result: next });
        return true;
      },
    });
    assert.deepEqual(await purge.count([' MAX@example.com ', 'not-an-address']), { positions: 1, messages: 0 });
    assert.deepEqual(await purge.purge(['MAX@example.com']), { positions: 1, messages: 1 });
    assert.equal(writes.length, 1);
    assert.equal(JSON.stringify(writes[0]?.result).includes('Lufthansa'), false);
  });

  it('a row that changed under the purge is read again, never overwritten', async () => {
    let current: StoredActionResult = { kind: WORKFLOW_ACTION_RESULT_KIND, data: twoPeople };
    let reads = 0;
    let raced = false;
    const purge = createWorkflowResultPurge({
      countPersonEntries: async () => ({ positions: 0, messages: 0 }),
      resultsWithPerson: async () => {
        reads += 1;
        return JSON.stringify(current).toLowerCase().includes('max@example.com') ? [{ id: 'row1', result: current }] : [];
      },
      storePersonRemoved: async (_id, read, next) => {
        // Another writer changes the row between the purge's read and its write.
        if (!raced) {
          raced = true;
          current = { kind: WORKFLOW_ACTION_RESULT_KIND, data: { ...twoPeople, mode: 'live' } };
        }
        if (JSON.stringify(read) !== JSON.stringify(current)) return false;
        current = next;
        return true;
      },
    });
    assert.deepEqual(await purge.purge(['max@example.com']), { positions: 1, messages: 1 });
    assert.equal(reads, 2, 'read again after the lost write');
    assert.equal(current.data.mode, 'live', 'the concurrent change survives');
    assert.equal(JSON.stringify(current).toLowerCase().includes('max@example.com'), false);
  });
});

describe('pageTypedResults (cursor paging)', () => {
  const at = '2026-12-08T07:00:00Z';
  const row = (seq: number, items: number, messages: number): RunStepTypedResult => ({
    id: `row${String(seq)}`,
    stepId: `s${String(seq)}`,
    seq,
    kind: WORKFLOW_ACTION_RESULT_KIND,
    data: {
      summary: [],
      items: Array.from({ length: items }, (_, i) => ({ id: `i${String(seq)}-${String(i)}`, subject: 's', status: i % 2 ? 'resolved' : 'open' })),
      messages: Array.from({ length: messages }, (_, i) => ({ to: `m${String(i)}`, channel: 'teams', at, outcome: 'delivered' })),
    },
    personalDataUntil: null,
    personalDataRemovedAt: null,
  });
  const results = [row(1, 3, 2), row(2, 0, 0), row(4, 4, 0)];

  function walk(limit: number, status?: readonly string[]): string[] {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 50; guard += 1) {
      const page = itemsPage(cursor, String(limit));
      assert.ok(page);
      const out = pageTypedResults(results, page, status);
      for (const s of out.steps) {
        seen.push(`step:${s.stepId}`, ...s.items.map((i) => i.id), ...s.messages.map((m) => m.to));
      }
      if (!out.nextCursor) return seen;
      cursor = out.nextCursor;
    }
    throw new Error('paging did not end');
  }

  it('walks every position and message once, in a stable order, at any page size', () => {
    const all = (seen: string[]) => seen.filter((x) => !x.startsWith('step:'));
    const expected = ['i1-0', 'i1-1', 'i1-2', 'm0', 'm1', 'i4-0', 'i4-1', 'i4-2', 'i4-3'];
    for (const limit of [1, 2, 3, 5, 200]) assert.deepEqual(all(walk(limit)), expected, `limit ${String(limit)}`);
  });

  it('shows a step without entries too', () => {
    assert.ok(walk(2).includes('step:s2'));
  });

  it('filters positions by status, totals included', () => {
    const page = pageTypedResults(results, itemsPage(undefined, undefined, { status: 'resolved' })!, ['resolved']);
    assert.deepEqual(page.steps[0]?.items.map((i) => i.id), ['i1-1']);
    assert.equal(page.steps[0]?.itemTotal, 1);
    assert.equal(page.nextCursor, null);
  });

  it('a cursor is valid only for the filters it was made for', () => {
    const first = pageTypedResults(results, itemsPage(undefined, '1', { status: 'open' })!, ['open']);
    assert.ok(first.nextCursor);
    assert.ok(itemsPage(first.nextCursor, '1', { status: 'open' }));
    assert.equal(itemsPage(first.nextCursor, '1', { status: 'resolved' }), null);
    assert.equal(itemsPage(first.nextCursor, '1'), null);
  });

  it('a page needs at most limit + 1 rows', () => {
    const empties = Array.from({ length: 10 }, (_, i) => row(i + 1, 0, 0));
    const page = pageTypedResults(empties, itemsPage(undefined, '3')!);
    assert.equal(page.steps.length, 3);
    assert.ok(page.nextCursor);
  });

  it('rejects a forged cursor and an out-of-range limit', () => {
    assert.equal(itemsPage('not-a-cursor', undefined), null);
    assert.equal(itemsPage(undefined, '0'), null);
    assert.equal(itemsPage(undefined, '501'), null);
  });
});

describe('action_result_invalid (ADR 0417 with ADR 0419)', () => {
  it('an invalid typed result is classified with its own code', () => {
    const cause = actionRunError(new ActionResultInvalidError("action 'x' returned an invalid workflowActionResult@1 result"), 'plugin');
    assert.equal(cause.code, 'action_result_invalid');
  });
});

describe('typed results are size-bounded (256 KiB)', () => {
  it('rejects a result above the byte limit instead of cutting it', () => {
    const big = {
      summary: [],
      items: Array.from({ length: 1000 }, (_, i) => ({ id: String(i), subject: 'x'.repeat(290), status: 'open' })),
    };
    const parsed = parseWorkflowActionResult(big);
    assert.equal(parsed.ok, false);
    assert.match(parsed.ok ? '' : parsed.problem, /bytes/);
  });
});
