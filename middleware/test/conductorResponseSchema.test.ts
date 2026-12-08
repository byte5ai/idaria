/**
 * #2639 — a human step's `responseSchema` is enforced:
 *
 *  - `resolveAwait` refuses a response that does not match it, before anything
 *    is recorded; the await stays open and the run does not move;
 *  - a matching response resolves the await as before; no schema = no check;
 *  - the operator route answers 422 `conductor.response_invalid` with the
 *    problems (paths and rules, never the submitted values);
 *  - publish validation refuses a schema that is not a JSON Schema.
 */

import { after, describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import express from 'express';

import { checkHumanResponse, validate, type JsonObject, type WorkflowGraph } from '@idaria/conductor-core';
import { AwaitResponseInvalidError, ConductorRunExecutor } from '../src/conductor/runExecutor.js';
import { createConductorRouter } from '../src/conductor/routes.js';

const DECISION_SCHEMA: JsonObject = {
  type: 'object',
  required: ['approved', 'reason'],
  properties: {
    approved: { type: 'boolean' },
    reason: { type: 'string', minLength: 3 },
  },
};

function humanGraph(responseSchema?: JsonObject): WorkflowGraph {
  return {
    entryStepId: 'h1',
    steps: [
      {
        id: 'h1',
        kind: 'human',
        human: {
          principal: { kind: 'role', ref: 'approvers' },
          channel: 'teams',
          message: 'ok?',
          ...(responseSchema ? { responseSchema } : {}),
        },
      },
    ],
    transitions: [],
  } as unknown as WorkflowGraph;
}

function makeHarness(graph: WorkflowGraph) {
  const recordedResponses: unknown[] = [];
  const closed: string[] = [];
  const steps: string[] = [];
  const run = {
    id: 'run1', workflowVersionId: 'v1', status: 'waiting', currentStepId: 'h1', context: {},
    triggerKind: 'manual', triggerSource: null, isDryRun: false, startedAt: new Date(0), endedAt: null,
    cancelRequestedBy: null, cancelRequestedAt: null,
  };
  const awaitRow = {
    id: 'aw1', runId: 'run1', stepId: 'h1', principalKind: 'role', principalRef: 'approvers',
    channelType: 'teams', message: 'ok?', quorum: 'any', reminderIntervalMs: null,
    deadlineAt: null, fallbackTransitionId: null, status: 'waiting', createdAt: new Date(0),
  };
  const executor = new ConductorRunExecutor({
    workflowStore: { async getVersion() { return { id: 'v1', workflowId: 'w1', version: 1, graph }; } } as never,
    runStore: {
      async get() { return run; },
      async acquireLease() {},
      async stepsForRun() { return []; },
      async isCancelRequested() { return false; },
      async recordStepAndAdvance(input: { stepId: string }) { steps.push(input.stepId); },
    } as never,
    awaitStore: {
      async get() { return awaitRow; },
      async recordResponse(_id: string, _responder: string, response: unknown) { recordedResponses.push(response); },
      async listResponses() { return []; },
      async close(id: string) { closed.push(id); return true; },
      async cancelForRun() { return 0; },
    } as never,
    effects: {
      async runAgentStep() { throw new Error('no effects here'); },
      async runActionStep() { throw new Error('no effects here'); },
    } as never,
    resolveRoleHolders: async () => ({ holders: ['alice'], partial: false, bySource: [] }),
  });
  return { executor, recordedResponses, closed, steps };
}

describe('#2639 resolveAwait checks the responseSchema', () => {
  it('refuses a response that does not match: nothing recorded, await open, run unmoved', async () => {
    const h = makeHarness(humanGraph(DECISION_SCHEMA));
    await assert.rejects(h.executor.resolveAwait('aw1', 'alice', { approved: true, reason: 'x' }), (err: unknown) => {
      assert.ok(err instanceof AwaitResponseInvalidError);
      assert.ok(err.problems.some((p) => p.startsWith('/reason')), err.problems.join('; '));
      return true;
    });
    await assert.rejects(h.executor.resolveAwait('aw1', 'alice', { approved: true }), AwaitResponseInvalidError);
    await assert.rejects(h.executor.resolveAwait('aw1', 'alice', 'yes'), AwaitResponseInvalidError);
    assert.deepEqual(h.recordedResponses, []);
    assert.deepEqual(h.closed, []);
    assert.deepEqual(h.steps, []);
  });

  it('resolves a matching response as before', async () => {
    const h = makeHarness(humanGraph(DECISION_SCHEMA));
    await h.executor.resolveAwait('aw1', 'alice', { approved: true, reason: 'looks fine' });
    assert.equal(h.recordedResponses.length, 1);
    assert.deepEqual(h.closed, ['aw1']);
  });

  it('a step without a responseSchema takes any response', async () => {
    const h = makeHarness(humanGraph());
    await h.executor.resolveAwait('aw1', 'alice', 'whatever');
    assert.deepEqual(h.closed, ['aw1']);
  });

  it('the check runs after the holder gate: a non-holder learns nothing about the schema', async () => {
    const h = makeHarness(humanGraph(DECISION_SCHEMA));
    await assert.rejects(h.executor.resolveAwait('aw1', 'mallory', {}), (err: unknown) => !(err instanceof AwaitResponseInvalidError));
  });

  it('problems name paths and rules, not the submitted values', () => {
    const check = checkHumanResponse(DECISION_SCHEMA, { approved: 'SECRET-VALUE', reason: 'SECRET-TOO-x' } as never);
    assert.equal(check.ok, false);
    assert.ok(!check.ok && check.problems.every((p) => !p.includes('SECRET')));
  });

  it('a schema that does not compile refuses every response (fail closed)', () => {
    const check = checkHumanResponse({ type: 'no-such-type' }, { approved: true });
    assert.equal(check.ok, false);
  });
});

describe('#2639 publish validation', () => {
  it('refuses a responseSchema that is not a JSON Schema', () => {
    const result = validate(humanGraph({ type: 'no-such-type' }));
    assert.ok(result.errors.some((e) => e.code === 'human_response_schema_invalid'));
  });

  it('accepts a valid responseSchema', () => {
    const result = validate(humanGraph(DECISION_SCHEMA));
    assert.ok(!result.errors.some((e) => e.code === 'human_response_schema_invalid'));
  });
});

describe('#2639 POST /awaits/:awaitId/respond', () => {
  const servers: Server[] = [];
  after(() => {
    for (const s of servers) s.close();
  });

  it('answers 422 conductor.response_invalid with the problems', async () => {
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as express.Request & { session?: unknown }).session = { sub: 'op-1' } as never;
      next();
    });
    const deps = {
      workflowStore: {} as never,
      runStore: {} as never,
      awaitStore: {} as never,
      roleStore: {} as never,
      scheduleStore: {} as never,
      executor: {
        async resolveAwait(awaitId: string) {
          throw new AwaitResponseInvalidError(awaitId, ['/reason must NOT have fewer than 3 characters']);
        },
      } as never,
      eventRouter: {} as never,
    };
    app.use('/api/v1/operator/conductors', createConductorRouter(deps as never));
    const server: Server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    servers.push(server);
    const port = (server.address() as AddressInfo).port;
    const res = await fetch(`http://127.0.0.1:${String(port)}/api/v1/operator/conductors/awaits/44444444-4444-4444-8444-444444444444/respond`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ response: { approved: true, reason: 'x' } }),
    });
    assert.equal(res.status, 422);
    const body = (await res.json()) as { code: string; problems: string[] };
    assert.equal(body.code, 'conductor.response_invalid');
    assert.deepEqual(body.problems, ['/reason must NOT have fewer than 3 characters']);
  });
});
