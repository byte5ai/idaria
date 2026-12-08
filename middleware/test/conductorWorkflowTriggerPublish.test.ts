import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { Trigger, WorkflowGraph } from '@idaria/conductor-core';

import { validatePublishGraph } from '../src/conductor/publishValidation.js';
import type { PublishedWorkflowGraph } from '../src/conductor/workflowTriggerPublish.js';

/** ADR 0435 — the publish check of declared triggers, kernel side. */

function graph(...triggers: Trigger[]): WorkflowGraph {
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

const follows = (...sources: string[]): Trigger => ({ id: 'after', kind: 'workflow', sourceWorkflows: sources });

function deps(published: PublishedWorkflowGraph[]) {
  return {
    templateKnownRefs: async () => ({ workflowSlugs: published.map((w) => w.slug) }),
    publishedWorkflowGraphs: async () => published,
  };
}

async function check(g: WorkflowGraph, published: PublishedWorkflowGraph[], slug = 'payment-reminder') {
  return validatePublishGraph(g, deps(published), new Date(), { slug });
}

describe('publish — declared trigger kinds (ADR 0435)', () => {
  it('refuses channel and agent with unsupported_trigger_kind', async () => {
    for (const kind of ['channel', 'agent'] as const) {
      const result = await check(graph({ id: 'old', kind }), []);
      assert.deepEqual(result.errors.map((e) => [e.code, e.nodeIds]), [['unsupported_trigger_kind', ['old']]]);
    }
  });

  it('accepts a workflow trigger on an existing library workflow', async () => {
    const result = await check(graph(follows('invoice-intake')), [{ slug: 'invoice-intake', graph: graph({ id: 'm', kind: 'manual' }) }]);
    assert.equal(result.ok, true);
    assert.equal(result.warnings, undefined);
  });

  it('refuses an unknown, the own and an ephemeral slug', async () => {
    const lib = [{ slug: 'invoice-intake', graph: graph() }];
    assert.deepEqual((await check(graph(follows('nope')), lib)).errors.map((e) => e.code), ['unknown_workflow_ref']);
    const own = await check(graph(follows('payment-reminder')), [...lib, { slug: 'payment-reminder', graph: graph() }]);
    assert.deepEqual(own.errors.map((e) => e.code), ['invalid_workflow_trigger']);
    assert.match(own.errors[0]!.message, /names the workflow itself/);
    // `eph-…` is never in the library list, and it is named as what it is.
    const eph = await validatePublishGraph(graph(follows('eph-discussion-1')), { publishedWorkflowGraphs: async () => lib }, new Date(), { slug: 'payment-reminder' });
    assert.deepEqual(eph.errors.map((e) => e.code), ['invalid_workflow_trigger']);
    assert.match(eph.errors[0]!.message, /ephemeral/);
  });

  it('refuses a pass path into an agent step of the source, accepts one into an action step', async () => {
    const lib = [{ slug: 'invoice-intake', graph: graph() }];
    const agent = await check(graph({ ...follows('invoice-intake'), pass: { answer: 'steps.draft.text' } }), lib);
    assert.deepEqual(agent.errors.map((e) => e.code), ['invalid_workflow_trigger']);
    assert.match(agent.errors[0]!.message, /output of an agent step of 'invoice-intake'/);
    const action = await check(graph({ ...follows('invoice-intake'), pass: { batchId: 'steps.read.data.batchId' } }), lib);
    assert.equal(action.ok, true);
  });

  it('refuses a cycle of two workflows, naming the slugs', async () => {
    const lib = [{ slug: 'invoice-intake', graph: graph({ id: 'back', kind: 'workflow', sourceWorkflows: ['payment-reminder'] }) }];
    const result = await check(graph(follows('invoice-intake')), lib);
    assert.deepEqual(result.errors.map((e) => e.code), ['workflow_trigger_cycle']);
    assert.match(result.errors[0]!.message, /payment-reminder → invoice-intake → payment-reminder/);
  });

  it('refuses a cycle of three workflows', async () => {
    const lib = [
      { slug: 'invoice-intake', graph: graph({ id: 'a', kind: 'workflow', sourceWorkflows: ['payment-reminder'] }) },
      { slug: 'dunning-letter', graph: graph({ id: 'b', kind: 'workflow', sourceWorkflows: ['invoice-intake'] }) },
    ];
    const result = await check(graph(follows('dunning-letter')), lib);
    assert.deepEqual(result.errors.map((e) => e.code), ['workflow_trigger_cycle']);
    assert.match(result.errors[0]!.message, /payment-reminder → invoice-intake → dunning-letter → payment-reminder/);
  });

  it('warns, without refusing, on a chain longer than three follow-ups', async () => {
    // w0 → w1 → w2 → payment-reminder → w4: four follow-ups after w0.
    const lib = [
      { slug: 'w0', graph: graph({ id: 'm', kind: 'manual' }) },
      { slug: 'w1', graph: graph(follows('w0')) },
      { slug: 'w2', graph: graph(follows('w1')) },
      { slug: 'w4', graph: graph(follows('payment-reminder')) },
    ];
    const result = await check(graph(follows('w2')), lib);
    assert.equal(result.ok, true);
    assert.deepEqual(result.warnings?.map((w) => w.code), ['workflow_trigger_chain_long']);
    assert.match(result.warnings![0]!.message, /w0 → w1 → w2 → payment-reminder → w4/);

    const three = await check(graph(follows('w1')), lib.filter((w) => w.slug !== 'w4'));
    assert.equal(three.warnings, undefined);
  });
});
