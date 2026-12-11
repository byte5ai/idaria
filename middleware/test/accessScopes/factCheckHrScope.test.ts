/**
 * ADR 0424 — the fact check reads HR records only for the readers of the turn
 * it checks, through the HR plugin's scoped tool and its check point, and a
 * verdict that rests on such a read keeps no values in storage.
 */

import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';

import { DeterministicChecker, FactCheckStore, type HardClaim, type OdooReader, type FactCheckPipeline } from '@idaria/fact-check';

import type { ChatStreamEvent } from '../../packages/harness-channel-sdk/src/chatAgent.js';
import type { AgentRuntime } from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import { addTurnLabels } from '../../packages/harness-agent-runtime/src/discretion/turnLabels.js';
import { createFactCheckHarness } from '../_helpers/factCheckServiceHarness.js';
import { approved, blocked } from '../_helpers/factCheckVerdictFixtures.js';

import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import {
  ACCESS_SCOPE_TOOL_REFUSAL,
  type ToolAccessAuthority,
} from '../../packages/harness-agent-runtime/src/toolAccessScope.js';
import { createDiscretionTurnState } from '../../packages/harness-agent-runtime/src/discretion/turnLabels.js';
import { ToolReplayLedger } from '../../packages/harness-agent-runtime/src/toolReplayLedger.js';
import { turnContext } from '../../packages/harness-agent-runtime/src/turnContext.js';
import {
  HR_RECORDS_TOOL,
  ScopedReadUnavailableError,
  accessScopeLabels,
  labelsOf,
  runInVerificationContext,
  scopedHrReader,
  type VerificationContext,
} from '../../packages/harness-agent-runtime/src/factCheckScope.js';
import { runWithCallAudience, setToolAccessAuthority } from '../_helpers/kernelBootHandlesSrc.js';
import { FactCheckService } from '../_helpers/kernelBuiltHoldersSrc.js';

const HR_PLUGIN = '@idaria/agent-odoo-hr';
const LEAVES = [
  { id: 1, number_of_days: 3, state: 'validate', employee_id: [7, 'x'] },
  { id: 2, number_of_days: 2, state: 'validate', employee_id: [7, 'x'] },
];

const total = (value: number): HardClaim => ({
  id: 'c1',
  text: `${String(value)} Tage`,
  type: 'aggregate',
  value,
  expectedSource: 'odoo',
  odooRecord: { model: 'hr.leave' },
  relatedEntities: ['hr.employee:7'],
  aggregation: 'sum',
});

function stubOdoo(rows: unknown[] | ((model: string) => unknown), calls: string[]): OdooReader {
  return {
    execute: async (req) => {
      calls.push(`${req.model}.${req.method}`);
      return typeof rows === 'function' ? rows(req.model) : rows;
    },
  };
}

describe('ADR 0424 — the deterministic checker reads HR records only through hrReader', () => {
  it('without an hrReader an HR claim stays unverified and nothing is read', async () => {
    const calls: string[] = [];
    const checker = new DeterministicChecker({ odoo: stubOdoo(LEAVES, calls), log: () => {} });
    const verdict = await checker.check(total(5));
    assert.equal(verdict.status, 'unverified');
    assert.deepEqual(calls, [], 'no HR model went through the plain reader');
  });

  it('with an hrReader the claim is checked, and a contradiction is marked scoped', async () => {
    const plain: string[] = [];
    const hr: string[] = [];
    const checker = new DeterministicChecker({ odoo: stubOdoo([], plain), log: () => {} });
    const ok = await checker.check(total(5), { hrReader: stubOdoo(LEAVES, hr) });
    assert.equal(ok.status, 'verified');
    const wrong = await checker.check(total(9), { hrReader: stubOdoo(LEAVES, hr) });
    assert.equal(wrong.status, 'contradicted');
    assert.equal(wrong.status === 'contradicted' ? wrong.scoped : undefined, true);
    assert.ok(hr.length > 0 && plain.length === 0, 'HR went through hrReader only');
  });

  it('a contradiction from a non-HR read is not marked scoped', async () => {
    const checker = new DeterministicChecker({
      odoo: stubOdoo([{ id: 1, amount_total: 100 }], []),
      log: () => {},
    });
    const verdict = await checker.check({
      id: 'c2',
      text: '200 EUR',
      type: 'amount',
      value: 200,
      expectedSource: 'odoo',
      odooRecord: { model: 'account.move', id: 1 },
      relatedEntities: [],
    } as HardClaim);
    assert.equal(verdict.status, 'contradicted');
    assert.equal(verdict.status === 'contradicted' ? verdict.scoped : 'x', undefined);
  });
});

describe('ADR 0424 — a scoped verdict keeps no values in the fact check store', () => {
  it('stores neither claim text, claimed value, truth nor detail', async () => {
    const rows: unknown[][] = [];
    const pool = { query: async (_sql: string, params: unknown[]) => void rows.push(params) };
    const store = new FactCheckStore({ pool: pool as never, tenant: 't', log: () => {} });
    const claim = total(9);
    await store.persist({
      input: { runId: 'r1', userMessage: 'q', answer: 'a' },
      verdict: {
        status: 'blocked',
        claims: [],
        contradictions: [{ status: 'contradicted', claim, truth: 5, source: 'odoo', detail: 'aggregate sum Δ=4', scoped: true }],
        latencyMs: 1,
      },
      mode: 'enforce',
      retryCount: 0,
    } as never);
    const contradiction = rows.find((p) => p.includes('c1'));
    assert.ok(contradiction, 'a contradiction row was written');
    assert.ok(!contradiction.includes('9 Tage') && !contradiction.includes('aggregate sum Δ=4'));
    assert.ok(!contradiction.includes('5') && !contradiction.includes('9'));
  });
});

function authority(held: boolean): ToolAccessAuthority {
  return {
    forReaders: async () => (held ? { outcome: 'held', via: 'binding' } : { outcome: 'refused', reason: 'not_held' }),
    forOriginator: async () => ({ outcome: 'refused', reason: 'no_originator' }),
    recordUnattendedUse: async () => undefined,
    labelReachesReaders: async () => held,
    labelReachesOriginator: async () => false,
  } as unknown as ToolAccessAuthority;
}

function registryWithHrTool(calls: unknown[]): NativeToolRegistry {
  const registry = new NativeToolRegistry();
  registry.register(HR_RECORDS_TOOL, {
    agentId: HR_PLUGIN,
    accessScope: 'hr.records',
    spec: { name: HR_RECORDS_TOOL, description: 'hr', input_schema: { type: 'object', properties: {} } },
    handler: async (input: unknown) => {
      seenTurn.push(turnContext.current()?.turnId);
      calls.push(input);
      return JSON.stringify(LEAVES);
    },
  } as never);
  return registry;
}

function context(): VerificationContext {
  return {
    audience: { kind: 'readers', readers: async () => [{ principal: 'user:erika.mustermann@example.test' }] },
    discretion: createDiscretionTurnState({}),
    turn: { turnId: 'turn-1', agentSlug: 'hr', turnDate: '2026-12-08' },
  };
}

const seenTurn: unknown[] = [];

const leaveQuery = { model: 'hr.leave', method: 'search_read', positionalArgs: [[]], kwargs: { fields: ['number_of_days'] } };

describe('ADR 0424 — the kernel reads HR records for the fact check through the scoped tool', () => {
  afterEach(() => setToolAccessAuthority(undefined));

  it('reads when the readers of the checked pass hold the scope, and labels the pass', async () => {
    setToolAccessAuthority(authority(true));
    const calls: unknown[] = [];
    const ctx = context();
    const rows = await runInVerificationContext(runWithCallAudience, ctx, () => scopedHrReader(registryWithHrTool(calls)).execute(leaveQuery));
    assert.deepEqual(rows, LEAVES);
    assert.deepEqual(calls, [{ model: 'hr.leave', method: 'search_read', positional_args: [[]], kwargs: { fields: ['number_of_days'] } }]);
    assert.deepEqual(accessScopeLabels(labelsOf(ctx)).labels, [{ kind: 'access_scope', plugin: HR_PLUGIN, scope: 'hr.records' }]);
  });

  it('runs the read in the checked pass\'s turn (id, agent, clock)', async () => {
    setToolAccessAuthority(authority(true));
    seenTurn.length = 0;
    await runInVerificationContext(runWithCallAudience, context(), () => scopedHrReader(registryWithHrTool([])).execute(leaveQuery));
    assert.deepEqual(seenTurn, ['turn-1']);
  });

  it('reads nothing from a tool under that name that is not the HR plugin\'s scoped one', async () => {
    setToolAccessAuthority(authority(true));
    for (const registration of [
      { agentId: '@acme/other', accessScope: 'hr.records' },
      { agentId: HR_PLUGIN },
      { agentId: HR_PLUGIN, accessScope: 'hr.absences' },
    ]) {
      const registry = new NativeToolRegistry();
      registry.register(HR_RECORDS_TOOL, {
        ...registration,
        spec: { name: HR_RECORDS_TOOL, description: 'hr', input_schema: { type: 'object', properties: {} } },
        handler: async () => JSON.stringify(LEAVES),
      } as never);
      await assert.rejects(
        runInVerificationContext(runWithCallAudience, context(), () => scopedHrReader(registry).execute(leaveQuery)),
        (err: unknown) => err instanceof ScopedReadUnavailableError && err.reason === 'no_tool',
        JSON.stringify(registration),
      );
    }
  });

  it('reads nothing when a reader lacks the scope', async () => {
    setToolAccessAuthority(authority(false));
    const calls: unknown[] = [];
    const ctx = context();
    await assert.rejects(
      runInVerificationContext(runWithCallAudience, ctx, () => scopedHrReader(registryWithHrTool(calls)).execute(leaveQuery)),
      (err: unknown) => err instanceof ScopedReadUnavailableError && err.reason === 'refused',
    );
    assert.deepEqual(calls, []);
    assert.equal(labelsOf(ctx).labels.length, 0);
  });

  it('reads nothing outside a verification context (no turn on record)', async () => {
    setToolAccessAuthority(authority(true));
    const calls: unknown[] = [];
    await assert.rejects(scopedHrReader(registryWithHrTool(calls)).execute(leaveQuery), ScopedReadUnavailableError);
    assert.deepEqual(calls, []);
  });

  it('reads nothing without the HR plugin tool', async () => {
    setToolAccessAuthority(authority(true));
    await assert.rejects(
      runInVerificationContext(runWithCallAudience, context(), () => scopedHrReader(new NativeToolRegistry()).execute(leaveQuery)),
      (err: unknown) => err instanceof ScopedReadUnavailableError && err.reason === 'no_tool',
    );
  });

  it('treats an error text or a shortened result as no evidence', async () => {
    setToolAccessAuthority(authority(true));
    for (const out of ['Error: odoo_upstream_500 — boom', JSON.stringify([{ id: 1 }, { _truncated: true, kept: 1, total: 9 }])]) {
      const registry = new NativeToolRegistry();
      registry.register(HR_RECORDS_TOOL, {
        agentId: HR_PLUGIN,
        accessScope: 'hr.records',
        spec: { name: HR_RECORDS_TOOL, description: 'hr', input_schema: { type: 'object', properties: {} } },
        handler: async () => out,
      } as never);
      await assert.rejects(
        runInVerificationContext(runWithCallAudience, context(), () => scopedHrReader(registry).execute(leaveQuery)),
        ScopedReadUnavailableError,
      );
    }
    assert.notEqual(ACCESS_SCOPE_TOOL_REFUSAL.startsWith('Error:'), false);
  });

  it('hands the scope label of a verification to the request\'s later passes', () => {
    const ledger = new ToolReplayLedger();
    ledger.addVerificationLabels({ labels: [{ kind: 'access_scope', plugin: HR_PLUGIN, scope: 'hr.records' }] });
    assert.deepEqual(ledger.verificationLabels.labels, [{ kind: 'access_scope', plugin: HR_PLUGIN, scope: 'hr.records' }]);
  });
});

describe('ADR 0424 — FactCheckService hands HR records to the pipeline only for a held tool in a known pass', () => {
  async function run(opts: { offered: string[]; withContext: boolean }) {
    const seen: { hrReader?: unknown }[] = [];
    const kept: unknown[] = [];
    const turnOutsideRead: (string | undefined)[] = [];
    const turnInRead: (string | undefined)[] = [];
    const ctx = context();
    const reader = {
      execute: async () => {
        turnInRead.push(turnContext.current()?.turnId);
        // What a held read leaves in the pass's label state.
        addTurnLabels([{ kind: 'access_scope', plugin: HR_PLUGIN, scope: 'hr.records' }]);
        return [];
      },
    };
    const agentRuntime = {
      agentId: 'hr',
      offeredToolNames: () => new Set(opts.offered),
      takeVerificationContext: () => (opts.withContext ? ctx : undefined),
      scopedHrReader: () => reader,
      keepVerificationLabels: (_input: unknown, labels: unknown) => void kept.push(labels),
      async *chatStream(): AsyncGenerator<ChatStreamEvent> {
        await Promise.resolve();
        yield { type: 'done', answer: 'Erika hat 5 Tage genommen.', toolCalls: 1, iterations: 1 };
      },
    } as unknown as AgentRuntime;
    const pipeline = {
      verify: async (input: { hrReader?: OdooReader }) => {
        seen.push(input);
        turnOutsideRead.push(turnContext.current()?.turnId);
        await input.hrReader?.execute(leaveQuery);
        return { status: 'skipped', reason: 'no_trigger', claims: [], latencyMs: 1 };
      },
    } as unknown as FactCheckPipeline;
    const service = new FactCheckService({ agentRuntime, pipeline, enabled: true, mode: 'shadow', log: () => {} });
    for await (const _ of service.chatStream({ userMessage: 'Wie viele Tage?' })) void _;
    return { seen, kept, ctx, turnOutsideRead, turnInRead };
  }

  it('passes a scoped reader when the agent holds the HR tool and the pass is known, and keeps the label', async () => {
    const { seen, kept, ctx, turnOutsideRead, turnInRead } = await run({ offered: [HR_RECORDS_TOOL], withContext: true });
    assert.ok(seen[0]?.hrReader, 'the pipeline got a reader');
    assert.deepEqual(turnInRead, [ctx.turn.turnId], 'the HR read runs in the pass\'s context');
    assert.deepEqual(turnOutsideRead, [undefined], 'the rest of the verification does not');
    assert.deepEqual(kept, [{ labels: [{ kind: 'access_scope', plugin: HR_PLUGIN, scope: 'hr.records' }] }]);
    assert.equal(labelsOf(ctx).labels.length, 1, 'the label landed in the pass\'s label state');
  });

  it('passes none when the agent does not hold the HR tool', async () => {
    const { seen, kept } = await run({ offered: ['odoo_accounting_execute'], withContext: true });
    assert.equal(seen[0]?.hrReader, undefined);
    assert.deepEqual(kept, []);
  });

  it('passes none without a known pass', async () => {
    const { seen } = await run({ offered: [HR_RECORDS_TOOL], withContext: false });
    assert.equal(seen[0]?.hrReader, undefined);
  });
});

describe('ADR 0424 — each pass is verified under its own context', () => {
  const ANSWER = 'Der Umsatz beträgt 1.234,56 €.';
  it('chat: the correction retry is verified under the retry pass\'s context', async () => {
    const h = createFactCheckHarness({
      mode: 'enforce',
      verificationContexts: true,
      results: [
        { answer: ANSWER, toolCalls: 1, iterations: 1, turnId: 't1' },
        { answer: 'Der Umsatz beträgt 4.100.000 €.', toolCalls: 1, iterations: 1, turnId: 't2' },
      ],
      verdicts: [blocked(), approved()],
    });
    await h.service.chat({ userMessage: 'Umsatz?', sessionScope: 's' });
    assert.equal(h.runTurnInputs.length, 2, 'the retry ran');
    assert.equal(h.takenContexts.length, 2);
    assert.equal(h.takenContexts[0], h.runTurnInputs[0]);
    assert.equal(h.takenContexts[1], h.runTurnInputs[1], 'the retry\'s own input, not the first');
  });

  it('stream: the correction retry is verified under the retry pass\'s context', async () => {
    const h = createFactCheckHarness({
      mode: 'enforce',
      verificationContexts: true,
      streams: [
        [{ type: 'done', answer: ANSWER, toolCalls: 1, iterations: 1 }],
        [{ type: 'done', answer: 'Der Umsatz beträgt 4.100.000 €.', toolCalls: 1, iterations: 1 }],
      ],
      verdicts: [blocked(), approved()],
    });
    await h.stream({ userMessage: 'Umsatz?', sessionScope: 's' });
    assert.equal(h.streamCalls.length, 2, 'the retry ran');
    assert.equal(h.takenContexts.length, 2);
    assert.equal(h.takenContexts[0], h.streamCalls[0]!.input);
    assert.equal(h.takenContexts[1], h.streamCalls[1]!.input);
  });
});
