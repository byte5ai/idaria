import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { JsonObject, Step, WorkflowGraph } from '@idaria/conductor-core';

import { validatePublishGraph } from '../src/conductor/publishValidation.js';

const graphFor = (step: Step): WorkflowGraph => ({ entryStepId: step.id, steps: [step], transitions: [] });

describe('Conductor publish validation', () => {
  it('refuses an unknown agent with the step ID', async () => {
    const result = await validatePublishGraph(graphFor({ id: 's', kind: 'agent', agentId: 'unknown' }), {
      templateKnownRefs: async () => ({ agentIds: ['known'] }),
    });
    assert.deepEqual(result.errors.map(({ code, nodeIds }) => [code, nodeIds]), [['unknown_agent_ref', ['s']]]);
  });

  it('requires action inputs that the tool declares and accepts runtime values', async () => {
    const actionId = 'mcp:server:tool';
    const deps = { templateKnownRefs: async () => ({
      actionIds: [actionId],
      requiredActionInputs: new Map([[actionId, ['query']]]),
    }) };
    const step: Step = { id: 's', kind: 'action', actionId };
    assert.equal((await validatePublishGraph(graphFor(step), deps)).errors[0]?.code, 'invalid_action_input');
    step.input = { query: '{{ctx.query}}' };
    assert.equal((await validatePublishGraph(graphFor(step), deps)).ok, true);
  });

  it('checks static webhook URLs and permits run tokens', async () => {
    const step: Step = { id: 's', kind: 'action', actionId: 'webhook.post', input: {} };
    const invalidInputs: JsonObject[] = [{}, { url: '/relative' }, { url: 'file:///tmp' }];
    for (const input of invalidInputs) {
      step.input = input;
      assert.equal((await validatePublishGraph(graphFor(step), {})).errors[0]?.code, 'invalid_action_input');
    }
    step.input = { url: '{{ctx.target}}' };
    assert.equal((await validatePublishGraph(graphFor(step), {})).ok, true);
  });

  it('refuses a cron trigger that the schedule check of ADR 0240 rejects (#2566)', async () => {
    const now = new Date('2026-12-08T09:00:00.000Z');
    const withCron = (cron: string, timezone?: string): WorkflowGraph => ({
      ...graphFor({ id: 's', kind: 'action', actionId: 'noop' }),
      triggers: [{ id: 't', kind: 'cron', cron, ...(timezone ? { timezone } : {}) }],
    });
    const refused: Array<[string, string]> = [
      ['not a cron', 'unsupported_syntax'],
      ['@daily', 'unsupported_syntax'],
      ['0 9 ? * 1', 'question_mark'],
      ['0 9 * * 5L', 'unsupported_syntax'],
      ['0 0 30 2 *', 'fires_at_most_once'],
    ];
    for (const [cron, reason] of refused) {
      const result = await validatePublishGraph(withCron(cron), {}, now);
      assert.equal(result.ok, false, cron);
      assert.equal(result.errors[0]?.code, 'invalid_cron', cron);
      assert.deepEqual(result.errors[0]?.nodeIds, ['t']);
      assert.ok(result.errors[0]?.message.includes(`(${reason})`), `${cron}: ${result.errors[0]?.message}`);
    }
    const empty: WorkflowGraph = { ...withCron('x'), triggers: [{ id: 't', kind: 'cron' }] };
    assert.equal((await validatePublishGraph(empty, {}, now)).errors[0]?.code, 'invalid_cron');
    assert.equal((await validatePublishGraph(withCron('0 8 * * 1'), {}, now)).ok, true);
    assert.equal((await validatePublishGraph(withCron('*/5 * * * *', 'europe/berlin'), {}, now)).ok, true);
  });

  it('refuses internal account UUIDs and keeps channel-directory UUIDs', async () => {
    const ref = '55197aac-0332-4978-9b11-bbae73fc2994';
    const graph = graphFor({ id: 's', kind: 'human', human: {
      principal: { kind: 'user', ref }, channel: 'teams', message: 'Approve',
    } });
    assert.equal((await validatePublishGraph(graph, { isOperatorAccountId: async () => true })).errors[0]?.code, 'invalid_user_ref');
    assert.equal((await validatePublishGraph(graph, { isOperatorAccountId: async () => false })).ok, true);
  });
});
