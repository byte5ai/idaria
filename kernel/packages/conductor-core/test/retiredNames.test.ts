import { describe, it, expect } from 'vitest';
import { checkTemplateManifest } from '../src/template.js';
import { validate } from '../src/validate.js';
import type { TemplateManifest, WorkflowGraph } from '../src/types.js';

// ADR 0463 — a named set of people is a `group`. A graph or a template manifest
// in the spelling of the time before (`role`) is refused by name: the author of
// a plugin template reads what to write, not a bare shape error.

/** A graph in today's spelling; `kind` and `ref` of the human step are set per test. */
function graphWith(principal: { kind: string; ref: string }): WorkflowGraph {
  return {
    entryStepId: 'sign',
    steps: [{ id: 'sign', kind: 'human', human: { principal, channel: 'teams', message: 'ok?' } }],
    transitions: [],
  } as unknown as WorkflowGraph;
}

function manifestWith(graph: WorkflowGraph, slots: Record<string, unknown>): TemplateManifest {
  return {
    id: 'sign-off',
    name: 'Sign-off',
    description: 'A group signs off.',
    useCase: 'approval',
    defaultSlug: 'sign-off',
    graph,
    slots,
  } as unknown as TemplateManifest;
}

describe('ADR 0463 — the retired spelling is refused by name', () => {
  it('accepts a principal of kind group', () => {
    expect(validate(graphWith({ kind: 'group', ref: 'approvers' })).errors).toEqual([]);
  });

  it('refuses a principal of kind role and says what to write', () => {
    const result = validate(graphWith({ kind: 'role', ref: 'approvers' }));
    expect(result.ok).toBe(false);
    expect(result.errors.map((e) => e.code)).toEqual(['retired_principal_kind']);
    expect(result.errors[0]?.message).toContain("kind: 'group'");
    expect(result.errors[0]?.nodeIds).toEqual(['sign']);
  });

  it('refuses a slot:role: placeholder even under kind group', () => {
    const result = validate(graphWith({ kind: 'group', ref: 'slot:role:approver' }));
    expect(result.errors.map((e) => e.code)).toEqual(['retired_principal_kind']);
    expect(result.errors[0]?.message).toContain('slot:group:<key>');
  });

  it('does not throw on JSON that is no graph', () => {
    for (const junk of [null, 7, 'x', [], { steps: 'no' }, { steps: [null, 3, { human: null }, { human: { principal: 'x' } }] }]) {
      expect(() => validate(junk as unknown as WorkflowGraph)).not.toThrow();
    }
  });

  it('refuses a manifest that declares slots.roles', () => {
    const manifest = manifestWith(graphWith({ kind: 'group', ref: 'slot:group:approver' }), {
      roles: [{ key: 'approver', label: 'Approver' }],
    });
    const errors = checkTemplateManifest(manifest).errors;
    const retired = errors.find((e) => e.code === 'template_retired_slot_kind');
    expect(retired?.message).toContain("'slots.groups'");
  });

  it('names both retired spellings of an old plugin template, without slot noise', () => {
    const manifest = manifestWith(graphWith({ kind: 'role', ref: 'slot:role:approver' }), {
      roles: [{ key: 'approver', label: 'Approver' }],
    });
    const codes = checkTemplateManifest(manifest).errors.map((e) => e.code);
    expect(codes).toContain('template_retired_slot_kind');
    expect(codes).toContain('retired_principal_kind');
    expect(codes).not.toContain('template_undeclared_slot');
    expect(codes).not.toContain('shape');
  });

  it('accepts the same template in today’s spelling', () => {
    const manifest = manifestWith(graphWith({ kind: 'group', ref: 'slot:group:approver' }), {
      groups: [{ key: 'approver', label: 'Approver' }],
    });
    expect(checkTemplateManifest(manifest).errors).toEqual([]);
  });
});
