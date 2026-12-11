// ADR 0435 — declared trigger kinds: `channel`/`agent` refused, the `workflow` trigger's shape.
import { describe, it, expect } from 'vitest';
import { validate } from '../src/validate.js';
import { passPathRefusal, workflowTriggerOutcomes } from '../src/workflowTrigger.js';
import { validateGraphShape } from '../src/schema.js';
import type { KnownRefs, Trigger, ValidationCode, WorkflowGraph } from '../src/types.js';

function graphWith(...triggers: Trigger[]): WorkflowGraph {
  return {
    entryStepId: 'read',
    steps: [
      { id: 'read', kind: 'action', actionId: 'invoices.read' },
      { id: 'draft', kind: 'agent', agentId: 'clerk' },
    ],
    transitions: [{ id: 't1', source: 'read', target: 'draft' }],
    triggers,
  };
}

function codes(graph: WorkflowGraph, knownRefs?: KnownRefs): ValidationCode[] {
  return validate(graph, knownRefs).errors.map((e) => e.code);
}

const afterIntake: Trigger = {
  id: 'after-intake',
  kind: 'workflow',
  sourceWorkflows: ['invoice-intake'],
  outcomes: ['completed'],
  filter: { op: 'gt', path: 'ctx.steps.read.data.openCount', value: 0 },
  pass: { batchId: 'steps.read.data.batchId' },
};

describe('declared trigger kinds (ADR 0435)', () => {
  it.each(['channel', 'agent'] as const)('refuses a %s trigger with unsupported_trigger_kind and names the replacement', (kind) => {
    const result = validate(graphWith({ id: 'old', kind }));
    expect(result.ok).toBe(false);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ code: 'unsupported_trigger_kind', nodeIds: ['old'] });
    expect(result.errors[0]?.message).toMatch(kind === 'channel' ? /'event' trigger/ : /'workflow'/);
  });

  it('still reads a stored graph with a channel trigger through the shape gate', () => {
    expect(validateGraphShape(graphWith({ id: 'old', kind: 'channel' })).ok).toBe(true);
  });

  it('accepts a well-formed workflow trigger', () => {
    expect(validate(graphWith(afterIntake), { workflowSlugs: ['invoice-intake'] })).toEqual({ ok: true, errors: [] });
  });

  it('accepts a workflow trigger with only sourceWorkflows', () => {
    expect(codes(graphWith({ id: 'w', kind: 'workflow', sourceWorkflows: ['invoice-intake'] }))).toEqual([]);
  });

  it('needs 1 to 10 exact, distinct source slugs', () => {
    expect(codes(graphWith({ id: 'w', kind: 'workflow' }))).toEqual(['invalid_workflow_trigger']);
    expect(codes(graphWith({ id: 'w', kind: 'workflow', sourceWorkflows: [] }))).toEqual(['invalid_workflow_trigger']);
    const eleven = Array.from({ length: 11 }, (_, i) => `wf-${i}`);
    expect(codes(graphWith({ id: 'w', kind: 'workflow', sourceWorkflows: eleven }))).toEqual(['invalid_workflow_trigger']);
    expect(codes(graphWith({ id: 'w', kind: 'workflow', sourceWorkflows: ['invoice-*'] }))).toEqual(['invalid_workflow_trigger']);
    expect(codes(graphWith({ id: 'w', kind: 'workflow', sourceWorkflows: ['a', 'a'] }))).toEqual(['invalid_workflow_trigger']);
    expect(codes(graphWith({ id: 'w', kind: 'workflow', sourceWorkflows: [' a'] }))).toEqual(['invalid_workflow_trigger']);
  });

  it('reports a source slug the known set lacks as unknown_workflow_ref', () => {
    expect(codes(graphWith(afterIntake), { workflowSlugs: ['payment-reminder'] })).toEqual(['unknown_workflow_ref']);
  });

  it('takes a non-empty subset of completed and failed as outcomes; cancelled is no value', () => {
    expect(codes(graphWith({ ...afterIntake, outcomes: ['completed', 'failed'] }))).toEqual([]);
    expect(codes(graphWith({ ...afterIntake, outcomes: [] }))).toEqual(['invalid_workflow_trigger']);
    const cancelled = { ...afterIntake, outcomes: ['cancelled'] } as unknown as Trigger;
    expect(codes(graphWith(cancelled))).toEqual(['invalid_workflow_trigger']);
    expect(codes(graphWith({ ...afterIntake, outcomes: ['failed', 'failed'] }))).toEqual(['invalid_workflow_trigger']);
  });

  it('bounds pass to 10 entries and refuses transcript paths', () => {
    const eleven = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`k${i}`, `input.v${i}`]));
    expect(codes(graphWith({ ...afterIntake, pass: eleven }))).toEqual(['invalid_workflow_trigger']);
    expect(codes(graphWith({ ...afterIntake, pass: { t: 'transcriptText' } }))).toEqual(['invalid_workflow_trigger']);
    expect(codes(graphWith({ ...afterIntake, pass: { t: 'transcript.0.text' } }))).toEqual(['invalid_workflow_trigger']);
    expect(codes(graphWith({ ...afterIntake, pass: { '': 'input.a' } }))).toEqual(['invalid_workflow_trigger']);
  });

  it('takes plain names as pass keys only', () => {
    for (const key of ['a.b', '1st', 'has space', '__proto__']) {
      const pass = JSON.parse(`{${JSON.stringify(key)}: "steps.read.data.batchId"}`) as Record<string, string>;
      expect(codes(graphWith({ ...afterIntake, pass }))).toEqual(['invalid_workflow_trigger']);
    }
    expect(codes(graphWith({ ...afterIntake, pass: { batch_Id2: 'steps.read.data.batchId' } }))).toEqual([]);
  });

  it('refuses eventId, cron and timezone on a workflow trigger, once each', () => {
    expect(codes(graphWith({ ...afterIntake, eventId: 'invoice.done' }))).toEqual(['invalid_workflow_trigger']);
    expect(codes(graphWith({ ...afterIntake, cron: '0 8 * * 1' }))).toEqual(['invalid_workflow_trigger']);
    expect(codes(graphWith({ ...afterIntake, timezone: 'Europe/Berlin' }))).toEqual(['invalid_workflow_trigger']);
  });

  it('keeps sourceWorkflows, outcomes and pass off the other kinds', () => {
    expect(codes(graphWith({ id: 'm', kind: 'manual', sourceWorkflows: ['invoice-intake'] }))).toEqual(['invalid_workflow_trigger']);
    expect(codes(graphWith({ id: 'e', kind: 'event', eventId: 'x.y', pass: { a: 'b' } }))).toEqual(['invalid_workflow_trigger']);
  });
});

describe('workflow trigger helpers', () => {
  it('defaults outcomes to completed', () => {
    expect(workflowTriggerOutcomes({ id: 'w', kind: 'workflow' })).toEqual(['completed']);
    expect(workflowTriggerOutcomes({ id: 'w', kind: 'workflow', outcomes: ['failed'] })).toEqual(['failed']);
  });

  it('refuses paths into agent steps and the transcript, allows the rest', () => {
    const source = graphWith();
    expect(passPathRefusal('steps.draft.text', source)).toBe('agent_output');
    expect(passPathRefusal('steps.draft', source)).toBe('agent_output');
    expect(passPathRefusal('steps', source)).toBe('agent_output');
    expect(passPathRefusal('transcriptText', source)).toBe('transcript');
    expect(passPathRefusal('steps.read.data.batchId', source)).toBeNull();
    expect(passPathRefusal('batchId', source)).toBeNull();
    // Without the source graph only the transcript rule can apply.
    expect(passPathRefusal('steps.draft.text')).toBeNull();
  });
});
