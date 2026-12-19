/**
 * The loop guard counts a repeat for a tool whose result the Privacy Shield
 * interns.
 *
 * The model reads an interned result as a digest that names a new dataset id
 * on every interning, so the model copies of two equal results never match.
 * The guard compares what the tool returned instead: identical calls with
 * identical results get the steer at the third repeat and lose their tools at
 * the fifth, on the buffered and on the streaming loop.
 *
 * Imported from SOURCE like the other shield tests of this folder. All values
 * are synthetic.
 */

import { strict as assert } from 'node:assert';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import type { LlmRequest, LlmResponse } from '@idaria/llm-provider';
import type { PrivacyShieldService } from '@idaria/plugin-api';

import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import { type AgentRuntimeOptions } from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import {
  REQUEST,
  drain,
  maskingPrivacy,
  registerWriteTool,
  scriptedModel,
  text,
  toolCalls,
  toolResultContents,
  type ScriptedModel,
} from '../_helpers/replayTurnFixture.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';

const STEER = /already called `lookup_rate` with identical arguments 3 times/;

/** `maskingPrivacy` whose digest names a new dataset id per interning, as the
 *  real shield's does. */
function freshIdPerInterning(): PrivacyShieldService {
  const { service } = maskingPrivacy();
  let seq = 0;
  return {
    ...service,
    internToolResultV4: async (request) => {
      seq += 1;
      const id = `ds_${String(seq).padStart(4, '0')}`;
      return {
        digestText: `[privacy-shield-v4] dataset ${id} from ${request.toolName}: 1 row`,
        datasetId: id,
      };
    },
  } as PrivacyShieldService;
}

/** Every text block the request carries next to its tool results. */
function userTexts(request: LlmRequest | undefined): string[] {
  const out: string[] = [];
  const messages = (request as { messages?: unknown[] } | undefined)?.messages ?? [];
  for (const message of messages) {
    const content = (message as { content?: unknown }).content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      const b = block as { type?: string; text?: unknown };
      if (b.type === 'text' && typeof b.text === 'string') out.push(b.text);
    }
  }
  return out;
}

function hasTools(request: LlmRequest | undefined): boolean {
  const r = request as { tools?: unknown[]; toolChoice?: unknown; tool_choice?: unknown } | undefined;
  if ((r?.tools ?? []).length === 0) return false;
  return JSON.stringify(r?.toolChoice ?? r?.tool_choice ?? '').includes('none') === false;
}

interface Run {
  readonly model: ScriptedModel;
  readonly executions: () => number;
  readonly agentRuntime: InstanceType<typeof AgentRuntime>;
}

function setup(result: (execution: number) => string, calls: number): Run {
  const responses: LlmResponse[] = [];
  for (let i = 0; i < calls; i++) responses.push(toolCalls(['lookup_rate', { year: 2026 }]));
  // The request after the last call ends the turn, with or without tools.
  responses.push(text('Fertig.'), text('Fertig.'));
  const model = scriptedModel(responses);
  const registry = new NativeToolRegistry();
  const tool = registerWriteTool(registry, 'lookup_rate', (_input, execution) =>
    Promise.resolve(result(execution)),
  );
  const privacy = freshIdPerInterning();
  const agentRuntime = new AgentRuntime({
    provider: model.provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 20,
    domainTools: [],
    nativeToolRegistry: registry,
    privacyShield: () => privacy,
  } as AgentRuntimeOptions);
  return { model, executions: () => tool.inputs.length, agentRuntime };
}

for (const mode of ['buffered', 'streamed'] as const) {
  const run = async (r: Run): Promise<void> => {
    if (mode === 'buffered') await r.agentRuntime.runTurn(REQUEST);
    else await drain(r.agentRuntime.chatStream(REQUEST));
  };

  describe(`loop guard under the Privacy Shield (${mode})`, () => {
    beforeEach(() => {
      mock.method(console, 'warn', () => undefined);
    });
    afterEach(() => {
      mock.restoreAll();
    });

    it('MUTATION CHECK: steers at the third identical interned result and stops tools at the fifth', async () => {
      const r = setup(() => '{"rate":"28 EUR"}', 5);

      await run(r);

      const digests = toolResultContents(r.model.requests[5]);
      assert.equal(digests.length, 5);
      assert.equal(new Set(digests).size, 5, 'every digest names its own dataset id');
      assert.equal(r.executions(), 5);
      // Request n+1 carries the result of call n.
      assert.equal(userTexts(r.model.requests[2]).some((t) => STEER.test(t)), false);
      assert.equal(userTexts(r.model.requests[3]).some((t) => STEER.test(t)), true, 'no steer after the third repeat');
      assert.equal(hasTools(r.model.requests[4]), true);
      assert.equal(hasTools(r.model.requests[5]), false, 'tool use went on after the fifth repeat');
      assert.equal(r.model.requests.length, 6);
    });

    it('does not count results that differ, although every digest looks alike', async () => {
      const r = setup((execution) => `{"rate":"${String(execution)} EUR"}`, 6);

      await run(r);

      assert.equal(r.executions(), 6);
      for (const request of r.model.requests) {
        assert.equal(userTexts(request).some((t) => STEER.test(t)), false);
        assert.equal(hasTools(request), true);
      }
    });
  });
}
