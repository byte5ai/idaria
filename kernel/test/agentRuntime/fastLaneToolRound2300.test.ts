/**
 * #2300 / ADR-0265 — the call the fast lane already ran reaches the agent as
 * its first tool round (`tool_use` + `tool_result`), not as system text: the
 * handler does not run again, the Privacy Shield interns the output like any
 * result of that tool, and the fact check sees the call in the run trace.
 *
 * Real `AgentRuntime` and `FactCheckService` over a scripted model; all values
 * are synthetic.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { LlmRequest } from '@idaria/llm-provider';
import type { TurnHookPoint, TurnHookRunner } from '@idaria/orchestrator';

import type { ChatTurnInput } from '../../packages/harness-channel-sdk/src/chatAgent.js';
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import {
  EMAIL,
  REQUEST,
  drain,
  maskingPrivacy,
  text,
  toolResultContents,
  verifiedTurn,
} from '../_helpers/replayTurnFixture.js';
import { approved } from '../_helpers/factCheckVerdictFixtures.js';

const TOOL = 'odoo_query';
const OUTPUT = `{"records":[{"id":1,"display":"Acme","email":"${EMAIL}"}]}`;

function readTool(): { registry: NativeToolRegistry; runs: () => number } {
  const registry = new NativeToolRegistry();
  let runs = 0;
  registry.register(TOOL, {
    handler: () => {
      runs += 1;
      return Promise.resolve(OUTPUT);
    },
    spec: {
      name: TOOL,
      description: 'reads records',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    } as never,
    domain: 'test.partner',
  });
  return { registry, runs: () => runs };
}

const INPUT: ChatTurnInput = {
  ...REQUEST,
  fastLaneCall: {
    tool: TOOL,
    input: { model: 'res.partner', limit: 100 },
    output: OUTPUT,
    reason: 'summary-unresolvable',
    rows: 1,
  },
};

interface HookCall {
  readonly point: TurnHookPoint;
  readonly payload: { toolName?: string; toolFailed?: boolean } | undefined;
}

function recordingHooks(): { runner: TurnHookRunner; calls: HookCall[] } {
  const calls: HookCall[] = [];
  const runner: TurnHookRunner = {
    run(point, _ctx, payload) {
      calls.push({ point, payload: payload as HookCall['payload'] });
      return Promise.resolve([]);
    },
  };
  return { runner, calls };
}

function afterToolCalls(calls: readonly HookCall[]): HookCall['payload'][] {
  return calls.filter((c) => c.point === 'onAfterToolCall').map((c) => c.payload);
}

const FAILED_INPUT: ChatTurnInput = {
  ...INPUT,
  fastLaneCall: { ...INPUT.fastLaneCall!, output: 'Error: upstream refused the token', reason: 'tool-error' },
};

function systemText(request: LlmRequest | undefined): string {
  return JSON.stringify((request as { system?: unknown } | undefined)?.system ?? '');
}

describe('fast lane hands its executed call over as a tool round (#2300)', () => {
  it('without a shield: the output is a tool result, the handler does not run, the fact check sees the call', async () => {
    const tool = readTool();
    const t = verifiedTurn({
      responses: [text('Acme ist der Kunde.')],
      verdicts: [approved()],
      registry: tool.registry,
    });
    await t.service.chat(INPUT);
    assert.equal(tool.runs(), 0, 'the tool ran a second time');
    const first = t.model.requests[0];
    assert.deepEqual(toolResultContents(first), [OUTPUT]);
    assert.doesNotMatch(systemText(first), /Acme/, 'tool output reached the system text');
    assert.match(JSON.stringify(first), /Kernel-Hinweis/);
    assert.ok(
      t.verifyInputs[0]?.domainToolsCalled?.includes(TOOL),
      `fact check did not see the call: ${JSON.stringify(t.verifyInputs[0]?.domainToolsCalled)}`,
    );
  });

  it('under a shield: the output is interned like any result of that tool', async () => {
    const tool = readTool();
    const privacy = maskingPrivacy();
    const t = verifiedTurn({
      responses: [text('Acme ist der Kunde.')],
      verdicts: [approved()],
      registry: tool.registry,
      mode: 'shadow',
      agentRuntime: { privacyShield: () => privacy.service },
    });
    await t.agentRuntime.runTurn(INPUT);
    assert.equal(tool.runs(), 0);
    const first = t.model.requests[0];
    const [result] = toolResultContents(first);
    assert.match(result ?? '', /^«dataset:odoo_query»/);
    assert.equal(JSON.stringify(first).includes(EMAIL), false, 'raw value reached the model');
  });

  it('the streaming path replays the same round', async () => {
    const tool = readTool();
    const t = verifiedTurn({
      responses: [text('Acme ist der Kunde.')],
      verdicts: [approved()],
      registry: tool.registry,
    });
    await drain(t.agentRuntime.chatStream(INPUT));
    assert.equal(tool.runs(), 0);
    assert.deepEqual(toolResultContents(t.model.requests[0]), [OUTPUT]);
  });

  it('a turn without a fast-lane call has no replayed round', async () => {
    const tool = readTool();
    const t = verifiedTurn({ responses: [text('ok')], verdicts: [approved()], registry: tool.registry });
    await t.agentRuntime.runTurn(REQUEST);
    assert.deepEqual(toolResultContents(t.model.requests[0]), []);
  });

  it('buffered: the replayed call fires onAfterToolCall, after onBeforeTurn', async () => {
    const tool = readTool();
    const hooks = recordingHooks();
    const t = verifiedTurn({
      responses: [text('Acme ist der Kunde.')],
      verdicts: [approved()],
      registry: tool.registry,
      agentRuntime: { turnHookRegistry: hooks.runner },
    });
    await t.agentRuntime.runTurn(INPUT);
    const points = hooks.calls.map((c) => c.point);
    assert.ok(points.indexOf('onBeforeTurn') < points.indexOf('onAfterToolCall'), points.join(','));
    const after = afterToolCalls(hooks.calls);
    assert.equal(after.length, 1);
    assert.equal(after[0]?.toolName, TOOL);
    assert.equal(after[0]?.toolFailed, false);
  });

  it('buffered: a failed replayed call reaches the hook as a failure', async () => {
    const tool = readTool();
    const hooks = recordingHooks();
    const t = verifiedTurn({
      responses: [text('Die Suche ist fehlgeschlagen.')],
      verdicts: [approved()],
      registry: tool.registry,
      agentRuntime: { turnHookRegistry: hooks.runner },
    });
    await t.agentRuntime.runTurn(FAILED_INPUT);
    const after = afterToolCalls(hooks.calls);
    assert.equal(after.length, 1);
    assert.equal(after[0]?.toolFailed, true);
  });

  it('streaming: the replayed call is a tool_use/tool_result pair and fires onAfterToolCall', async () => {
    const tool = readTool();
    const hooks = recordingHooks();
    const t = verifiedTurn({
      responses: [text('Die Suche ist fehlgeschlagen.')],
      verdicts: [approved()],
      registry: tool.registry,
      agentRuntime: { turnHookRegistry: hooks.runner },
    });
    const events = await drain(t.agentRuntime.chatStream(FAILED_INPUT));
    const use = events.find((e) => e.type === 'tool_use');
    const result = events.find((e) => e.type === 'tool_result');
    assert.ok(use?.type === 'tool_use' && use.name === TOOL, JSON.stringify(events));
    assert.ok(result?.type === 'tool_result' && result.id === use.id && result.isError === true);
    const after = afterToolCalls(hooks.calls);
    assert.equal(after.length, 1);
    assert.equal(after[0]?.toolName, TOOL);
    assert.equal(after[0]?.toolFailed, true);
    const done = events.find((e) => e.type === 'done');
    assert.equal(
      done?.type === 'done' ? done.toolCalls : undefined,
      events.filter((e) => e.type === 'tool_use').length,
      'the tool count and the traced calls differ',
    );
  });

  it('streaming: a successful replayed call completes the step', async () => {
    const tool = readTool();
    const hooks = recordingHooks();
    const t = verifiedTurn({
      responses: [text('Acme ist der Kunde.')],
      verdicts: [approved()],
      registry: tool.registry,
      agentRuntime: { turnHookRegistry: hooks.runner },
    });
    const events = await drain(t.agentRuntime.chatStream(INPUT));
    const result = events.find((e) => e.type === 'tool_result');
    assert.ok(result?.type === 'tool_result' && result.isError !== true, JSON.stringify(events));
    const after = afterToolCalls(hooks.calls);
    assert.equal(after.length, 1);
    assert.equal(after[0]?.toolName, TOOL);
    assert.equal(after[0]?.toolFailed, false);
  });

  it('streaming: a model failure after a successful replay ends degraded, not as a bare error', async () => {
    const tool = readTool();
    const t = verifiedTurn({ responses: [], verdicts: [], registry: tool.registry });
    const events = await drain(t.agentRuntime.chatStream(INPUT));
    assert.ok(events.some((e) => e.type === 'tool_result'), JSON.stringify(events));
    assert.equal(events.some((e) => e.type === 'error'), false, JSON.stringify(events));
    assert.ok(events.some((e) => e.type === 'done'), JSON.stringify(events));
  });
});
