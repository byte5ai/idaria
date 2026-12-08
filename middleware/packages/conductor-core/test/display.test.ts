import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PERSONAL_DATA_RETENTION_DAYS,
  nextStep,
  personalDataRetentionDays,
  validate,
  type WorkflowGraph,
} from '../src/index.js';

// ADR 0417 — display fields (step label/description/phase, graph phases) and the
// person-field retention. Display only: the engine never reads them.

const base: WorkflowGraph = {
  entryStepId: 'read',
  steps: [
    { id: 'read', kind: 'action', actionId: 'pleo_read', label: 'Offene Belege lesen', phase: 'lesen' },
    {
      id: 'remind',
      kind: 'action',
      actionId: 'pleo_remind',
      label: { en: 'Remind employees', de: 'Mitarbeitende erinnern' },
      description: 'Schickt eine Erinnerung je Person.',
      phase: 'erinnern',
    },
  ],
  transitions: [{ id: 't1', source: 'read', target: 'remind', label: { en: 'expenses open', de: 'Belege offen' } }],
  phases: [
    { id: 'lesen', label: 'Lesen' },
    { id: 'erinnern', label: { en: 'Remind', de: 'Erinnern' }, description: 'Nachrichten an Mitarbeitende' },
  ],
  retention: { personalDataDays: 30 },
};

const codes = (graph: WorkflowGraph): string[] => validate(graph).errors.map((e) => e.code);

describe('display fields (ADR 0417)', () => {
  it('a graph with labels, phases and retention validates', () => {
    expect(validate(base)).toEqual({ ok: true, errors: [] });
  });

  it('a step naming an undeclared phase is an error', () => {
    const graph = { ...base, steps: [{ ...base.steps[0]!, phase: 'pruefen' }, base.steps[1]!] };
    expect(codes(graph)).toEqual(['unknown_phase_ref']);
  });

  it('two phases with one id are an error', () => {
    expect(codes({ ...base, phases: [...base.phases!, { id: 'lesen', label: 'Nochmal' }] })).toEqual(['duplicate_phase_id']);
  });

  it('a whitespace-only label is invalid display text', () => {
    const graph = { ...base, steps: [{ ...base.steps[0]!, label: '   ' }, base.steps[1]!] };
    expect(codes(graph)).toEqual(['invalid_display_text']);
  });

  it('a whitespace-only transition label is invalid display text', () => {
    expect(codes({ ...base, transitions: [{ ...base.transitions[0]!, label: ' ' }] })).toEqual(['invalid_display_text']);
  });

  it('a transition label over 120 characters is a shape error', () => {
    expect(codes({ ...base, transitions: [{ ...base.transitions[0]!, label: 'x'.repeat(121) }] })).toEqual(['shape']);
  });

  it('length limits are enforced by the shape gate, never cut', () => {
    const tooLong = { ...base, steps: [{ ...base.steps[0]!, label: 'x'.repeat(121) }, base.steps[1]!] };
    expect(codes(tooLong)).toEqual(['shape']);
    const tooManyPhases = { ...base, phases: Array.from({ length: 21 }, (_, i) => ({ id: `p${String(i)}`, label: 'P' })) };
    expect(codes(tooManyPhases)).toEqual(['shape']);
    const longDescription = { ...base, phases: [{ id: 'lesen', label: 'L', description: { en: 'x'.repeat(501) } }, base.phases![1]!] };
    expect(codes(longDescription)).toEqual(['shape']);
  });

  it('retention outside 1..365 is a shape error', () => {
    expect(codes({ ...base, retention: { personalDataDays: 366 } })).toEqual(['shape']);
    expect(codes({ ...base, retention: { personalDataDays: 0 } })).toEqual(['shape']);
    expect(codes({ ...base, retention: { personalDataDays: 1.5 } })).toEqual(['shape']);
  });

  it('the engine decides the same with or without display fields', () => {
    const bare: WorkflowGraph = {
      entryStepId: 'read',
      steps: base.steps.map(({ id, kind, actionId }) => ({ id, kind, ...(actionId ? { actionId } : {}) })),
      transitions: base.transitions.map(({ id, source, target }) => ({ id, source, target })),
    };
    expect(nextStep(base, 'read', { text: '' }, {})).toEqual(nextStep(bare, 'read', { text: '' }, {}));
  });
});

describe('personalDataRetentionDays', () => {
  it('defaults to 90 and reads a valid value', () => {
    expect(DEFAULT_PERSONAL_DATA_RETENTION_DAYS).toBe(90);
    expect(personalDataRetentionDays({})).toBe(90);
    expect(personalDataRetentionDays(base)).toBe(30);
    expect(personalDataRetentionDays({ retention: { personalDataDays: 9999 } })).toBe(90);
  });
});
