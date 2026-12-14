import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import { RealStepEffects, StepTimeoutError, DEFAULT_STEP_TIMEOUT_MS } from '../src/conductor/realStepEffects.js';
import { DEFAULT_RESUME_STALE_MS } from '../src/conductor/runResumeWorker.js';
import { AwaitResponderNotHolderError, ConductorRunExecutor } from '../src/conductor/runExecutor.js';

describe('resume-safety invariant', () => {
  it('the default per-step timeout is strictly less than the resume worker stale window', () => {
    // If this fails, a stalled step could be re-driven before it settles → at-least-once re-execution.
    assert.ok(
      DEFAULT_STEP_TIMEOUT_MS < DEFAULT_RESUME_STALE_MS,
      `step timeout (${DEFAULT_STEP_TIMEOUT_MS}) must be < resume stale window (${DEFAULT_RESUME_STALE_MS})`,
    );
  });
});

// Conductor Wave 3 — quorum 'all' (US5) + per-step hard timeout (US2 resume safety).

describe('RealStepEffects per-step hard timeout', () => {
  it('rejects an agent step that exceeds stepTimeoutMs', async () => {
    const neverResolves = new Promise(() => {}); // a turn that hangs forever
    const registry = {
      get: () => ({ built: { bundle: { agent: { chat: () => neverResolves } } } }),
    };
    const effects = new RealStepEffects({
      getRegistry: () => registry as never,
      stepTimeoutMs: 20,
    });
    await assert.rejects(
      () => effects.runAgentStep({ id: 's1', kind: 'agent', agentId: 'fallback' } as never, {}, { runId: 'r1' }),
      (err: unknown) => err instanceof StepTimeoutError,
    );
  });

  it('returns normally when the agent answers within budget', async () => {
    const registry = {
      get: () => ({ built: { bundle: { agent: { chat: async () => ({ text: 'done' }) } } } }),
    };
    const effects = new RealStepEffects({ getRegistry: () => registry as never, stepTimeoutMs: 1000 });
    const out = await effects.runAgentStep({ id: 's1', kind: 'agent', agentId: 'fallback' } as never, {}, { runId: 'r1' });
    assert.deepEqual(out.result, { text: 'done' });
  });
});

describe('ConductorRunExecutor.resolveAwait quorum=all', () => {
  // Minimal graph: a single human step with no outgoing transition → resolving it completes the run
  // (no driveFrom needed), so the test stays focused on the quorum close-gating.
  const graph = {
    entryStepId: 'h1',
    steps: [{ id: 'h1', kind: 'human', human: { principal: { kind: 'group', ref: 'approvers' }, channel: 'teams', message: 'ok?' } }],
    transitions: [],
  };

  function makeExecutor(opts: {
    responders: string[];
    members: string[];
    onClose: () => void;
    /** #333 phase 3 — simulates a member source that could not answer. */
    partial?: boolean;
    /** Keep what `recordResponse` writes, so `listResponses` reads it back. */
    recording?: boolean;
  }) {
    const responses = opts.responders.map((id) => ({ responderId: id, response: { approved: true } }));
    const awaitRow = {
      id: 'aw1', runId: 'run1', stepId: 'h1', principalKind: 'group', principalRef: 'approvers',
      channelType: 'teams', message: 'ok?', quorum: 'all', reminderIntervalMs: null, deadlineAt: null,
      fallbackTransitionId: null, status: 'waiting', createdAt: new Date(0),
    };
    const run = {
      id: 'run1', workflowVersionId: 'v1', status: 'waiting', currentStepId: 'h1', context: {},
      triggerKind: 'manual', triggerSource: null, startedAt: new Date(0), endedAt: null,
    };
    const awaitStore = {
      async get() { return awaitRow; },
      async recordResponse(_awaitId: string, responderId: string, response: unknown) {
        if (opts.recording) responses.push({ responderId, response: response as { approved: boolean } });
      },
      async listResponses() { return responses; },
      async close() { opts.onClose(); return true; },
    };
    const runStore = {
      async get() { return run; },
      async acquireLease() {},
      async stepsForRun() { return []; },
      async recordStepAndAdvance() {},
    };
    const workflowStore = {
      async getVersion() { return { id: 'v1', workflowId: 'w1', version: 1, graph }; },
    };
    return new ConductorRunExecutor({
      workflowStore: workflowStore as never,
      runStore: runStore as never,
      awaitStore: awaitStore as never,
      effects: {} as never,
      // #333 phase 3 — the resolver returns an AggregateMemberLookup so the executor can see a
      // partially-known member list. `partial: false` here reproduces the pre-phase-3 world:
      // one authoritative source, fully readable.
      resolveGroupMembers: async () => ({
        members: opts.members,
        partial: opts.partial ?? false,
        bySource: opts.partial
          ? [{ sourceId: 'entra', lookup: { outcome: 'unavailable' as const, code: 'source_error' as const, message: 'down' } }]
          : [],
      }),
    });
  }

  it('does NOT close while members are still outstanding', async () => {
    let closed = false;
    // alice responded; bob has not → quorum 'all' over [alice, bob] is incomplete.
    const exec = makeExecutor({ responders: ['alice'], members: ['alice', 'bob'], onClose: () => { closed = true; } });
    await exec.resolveAwait('aw1', 'alice', { approved: true });
    assert.equal(closed, false);
  });

  // ADR 0446 — the kernel passes the addresses of one resolved person; the first member answers.
  it('takes the first of a person\'s addresses that is a current member, and refuses when none is', async () => {
    let closed = false;
    const exec = makeExecutor({ responders: ['alice', 'bob'], members: ['alice', 'bob'], onClose: () => { closed = true; } });
    await exec.resolveAwait('aw1', ['bob.upn@contoso.example', 'BOB'], { approved: true });
    assert.equal(closed, true);
    await assert.rejects(
      () => makeExecutor({ responders: [], members: ['alice'], onClose: () => {} }).resolveAwait('aw1', ['mallory', 'eve'], { approved: true }),
      AwaitResponderNotHolderError,
    );
    await assert.rejects(
      () => makeExecutor({ responders: [], members: ['alice'], onClose: () => {} }).resolveAwait('aw1', [], { approved: true }),
      AwaitResponderNotHolderError,
    );
  });

  it('counts every address of the one person a group lists twice (mail and UPN)', async () => {
    let closed = false;
    const exec = makeExecutor({
      responders: [],
      members: ['bob@contoso.example', 'bob.upn@contoso.example'],
      recording: true,
      onClose: () => { closed = true; },
    });
    await exec.resolveAwait('aw1', ['bob@contoso.example', 'bob.upn@contoso.example'], { approved: true });
    assert.equal(closed, true);
  });

  it('closes + resumes once every current member has responded', async () => {
    let closed = false;
    const exec = makeExecutor({ responders: ['alice', 'bob'], members: ['alice', 'bob'], onClose: () => { closed = true; } });
    await exec.resolveAwait('aw1', 'bob', { approved: true });
    assert.equal(closed, true);
  });

  // #333 phase 3 — the fail-OPEN case this phase had to close.
  //
  // Once members can come from more than the local table, an unreachable source shrinks the
  // required set. Every member the executor still knows about may then have answered, so the
  // quorum looks satisfied — while the people the failed source knows about were never asked.
  // A four-eyes approval would complete on two. The pre-existing `required.length > 0` guard
  // covers the EMPTY case only; the partial case is the one that looks legitimate.
  it('REFUSES to close when the member list is partial, even though everyone known has responded', async () => {
    let closed = false;
    const exec = makeExecutor({
      responders: ['alice'],
      members: ['alice'], // all *known* members answered …
      partial: true, // … but a source was unreachable, so this is a lower bound
      onClose: () => { closed = true; },
    });
    await exec.resolveAwait('aw1', 'alice', { approved: true });
    assert.equal(closed, false, 'a partial member list must never satisfy quorum=all');
  });

  it('the same responses DO close once the member list is complete', async () => {
    // Control for the test above: identical inputs, `partial: false`. Without this pair the
    // refusal could pass for an unrelated reason and nobody would notice.
    let closed = false;
    const exec = makeExecutor({
      responders: ['alice'],
      members: ['alice'],
      partial: false,
      onClose: () => { closed = true; },
    });
    await exec.resolveAwait('aw1', 'alice', { approved: true });
    assert.equal(closed, true);
  });
});

// #754 — the other fail-OPEN path `groupMemberSource.ts` documents: "group has no member →
// take the fallback" may only fire on a RESOLVED empty list. On `unavailable` an empty list
// means "we could not ask", and taking the fallback would skip the human step entirely —
// exactly the outage-shaped bypass this regression pins down (openHumanAwait, runExecutor.ts).
describe('ConductorRunExecutor.startRun — no-member fallback fires on resolved-empty only (#754)', () => {
  // Single human group step, no fallbackTransitionId → "no member" records the step 'failed'
  // with actor.noHolder=true instead of parking; a partial+empty lookup must park instead of
  // reaching that record at all. Which of the two store calls fires is the assertion — not the
  // run's final status, which this minimal fake doesn't attempt to model faithfully.
  const graph = {
    entryStepId: 'h1',
    steps: [{ id: 'h1', kind: 'human', human: { principal: { kind: 'group', ref: 'approvers' }, channel: 'teams', message: 'ok?' } }],
    transitions: [],
  };

  function makeExecutor(lookup: { members: string[]; partial: boolean }) {
    const recorded: Array<{ actor: unknown; status: string }> = [];
    let parkCount = 0;
    let awaitCreateCount = 0;
    const run = {
      id: 'run1', workflowVersionId: 'v1', status: 'running', currentStepId: 'h1', context: {},
      triggerKind: 'manual', triggerSource: null, startedAt: new Date(0), endedAt: null,
    };
    const workflowStore = {
      async getBySlug() { return { id: 'w1', slug: 'wf', status: 'published', activeVersionId: 'v1' }; },
      async getVersion() { return { id: 'v1', workflowId: 'w1', version: 1, graph }; },
    };
    const runStore = {
      async create() { return run; },
      async get() { return run; },
      async acquireLease() {},
      async stepsForRun() { return []; },
      async isCancelRequested() { return false; },
      async park() { parkCount += 1; },
      async recordStepAndAdvance(input: { actor: unknown; status: string }) {
        recorded.push({ actor: input.actor, status: input.status });
      },
    };
    const awaitStore = {
      async create() { awaitCreateCount += 1; },
    };
    const executor = new ConductorRunExecutor({
      workflowStore: workflowStore as never,
      runStore: runStore as never,
      awaitStore: awaitStore as never,
      effects: {
        async runAgentStep() { throw new Error('effects must not run in these tests'); },
        async runActionStep() { throw new Error('effects must not run in these tests'); },
      } as never,
      // #754 — the resolver Conductor is required to consult: an AggregateMemberLookup, not a
      // bare list, so `openHumanAwait` can distinguish "genuinely resolved, nobody holds this
      // group" from "a source could not answer, so we don't actually know".
      resolveGroupMembers: async () => ({
        members: lookup.members,
        partial: lookup.partial,
        bySource: lookup.partial
          ? [{ sourceId: 'entra', lookup: { outcome: 'unavailable' as const, code: 'source_error' as const, message: 'down' } }]
          : [],
      }),
    });
    return { executor, recorded, getParkCount: () => parkCount, getAwaitCreateCount: () => awaitCreateCount };
  }

  it('a RESOLVED empty member list ("nobody is in this group") takes the fallback — never parks', async () => {
    const { executor, recorded, getParkCount, getAwaitCreateCount } = makeExecutor({ members: [], partial: false });
    await executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true });
    assert.equal(getAwaitCreateCount(), 0, 'a resolved-empty group must never open an await for members that do not exist');
    assert.equal(getParkCount(), 0);
    assert.equal(recorded.length, 1, 'the no-member fallback path must record exactly one step');
    assert.deepEqual(recorded[0]!.actor, { kind: 'human', noHolder: true });
    assert.equal(recorded[0]!.status, 'failed'); // no fallbackTransitionId on this step
  });

  it('an UNAVAILABLE (partial) member lookup does NOT take the fallback — it parks instead', async () => {
    const { executor, recorded, getParkCount, getAwaitCreateCount } = makeExecutor({ members: [], partial: true });
    await executor.startRun({ slug: 'wf', payload: {}, awaitCompletion: true });
    assert.equal(
      recorded.length,
      0,
      'an unreachable member source must never be mistaken for "no members" and skip the human step',
    );
    assert.equal(getAwaitCreateCount(), 1, 'must park waiting for the real members once the source recovers');
    assert.equal(getParkCount(), 1);
  });
});
