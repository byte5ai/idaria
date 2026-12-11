/**
 * ADR-0195 (#2239) — `AgentRuntime.cliTurnPrivacy`, the shield a CLI turn
 * gets: the v4 tools are served by the handle, a data tool runs on the user's
 * values and its echo is masked again, the render swaps in the server answer,
 * and no guard means no shield (the CLI agent then refuses a shielded turn).
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { PrivacyShieldService } from '@idaria/plugin-api';

import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import { type AgentRuntimeOptions } from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import type { ToolDispatchResult } from '../../packages/harness-agent-runtime/src/toolDispatchService.js';
import { scriptedModel, text } from '../_helpers/replayTurnFixture.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';

const REAL = 'Projekt Falkenstein';
const PLACEHOLDER = 'PLATZHALTER-CUSTOM-1';

function service(log: string[]): PrivacyShieldService {
  return {
    v4ToolSpecs: () => [
      { name: 'v4_render_answer', description: 'render', input_schema: { type: 'object', properties: {} } },
    ],
    runV4Tool: async (input: { toolName: string }) => {
      log.push(`v4:${input.toolName}`);
      return { resultText: 'rendered ack' };
    },
    takeRenderedAnswerV4: async () => ({ text: `Tabelle zu ${REAL}`, maskedValues: [REAL] }),
    restoreToolInputValues: (_turnId: string, value: string) => value.split(PLACEHOLDER).join(REAL),
    remaskPromptValues: (_turnId: string, value: string) => value.split(REAL).join(PLACEHOLDER),
    restorePromptPseudonyms: async (_turnId: string, value: string) => value.split(PLACEHOLDER).join(REAL),
    finalizeTurn: async () => {
      log.push('finalize');
      return undefined;
    },
  } as unknown as PrivacyShieldService;
}

function agentRuntime(guard: PrivacyShieldService | undefined): AgentRuntime {
  return new AgentRuntime({
    provider: scriptedModel([text('ok')]).provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 4,
    domainTools: [],
    nativeToolRegistry: new NativeToolRegistry(),
    agentId: 'mira',
    privacyShield: () => guard,
  } as unknown as AgentRuntimeOptions);
}

describe('AgentRuntime.cliTurnPrivacy (ADR-0195)', () => {
  it('is undefined without a privacy shield', () => {
    assert.equal(agentRuntime(undefined).cliTurnPrivacy({ userMessage: 'x' }, 't0', 'sonnet'), undefined);
  });

  it('serves v4 tools from the handle and offers them with the directive', async () => {
    const log: string[] = [];
    const privacy = agentRuntime(service(log)).cliTurnPrivacy({ userMessage: 'x' }, 't1', 'sonnet')!;
    assert.deepEqual(privacy.tools.map((t) => t.name), ['v4_render_answer']);
    assert.match(privacy.directive, /v4_render_answer/);
    const base = { dispatch: async (): Promise<ToolDispatchResult> => ({ content: 'never' }) };
    const result = await privacy.wrapDispatch(base).dispatch('v4_render_answer', {}, undefined);
    assert.equal(result.content, 'rendered ack');
    assert.deepEqual(log, ['v4:v4_render_answer']);
  });

  it('runs a data tool on the user value and masks its echo again', async () => {
    const privacy = agentRuntime(service([])).cliTurnPrivacy({ userMessage: 'x' }, 't2', 'sonnet')!;
    const inputs: unknown[] = [];
    const base = {
      dispatch: async (_name: string, input: unknown): Promise<ToolDispatchResult> => {
        inputs.push(input);
        return { content: `found ${(input as { q: string }).q}` };
      },
    };
    const result = await privacy.wrapDispatch(base).dispatch('search_docs', { q: PLACEHOLDER }, undefined);
    assert.deepEqual(inputs, [{ q: REAL }]);
    assert.equal(result.content, `found ${PLACEHOLDER}`);
  });

  it('keeps the placeholder in an intern-exempt self tool input', async () => {
    const privacy = agentRuntime(service([])).cliTurnPrivacy({ userMessage: 'x' }, 't3', 'sonnet')!;
    const inputs: unknown[] = [];
    const base = {
      dispatch: async (_name: string, input: unknown): Promise<ToolDispatchResult> => {
        inputs.push(input);
        return { content: 'ok' };
      },
    };
    await privacy.wrapDispatch(base).dispatch('memory', { path: PLACEHOLDER }, undefined);
    assert.deepEqual(inputs, [{ path: PLACEHOLDER }]);
  });

  it('releases the server-rendered answer and finalizes once', async () => {
    const log: string[] = [];
    const privacy = agentRuntime(service(log)).cliTurnPrivacy({ userMessage: 'x' }, 't4', 'sonnet')!;
    const released = await privacy.releaseAnswer(`Model prose ${PLACEHOLDER}`);
    assert.equal(released.answer, `Tabelle zu ${REAL}`);
    assert.equal(released.answerSource, 'privacy-render');
    assert.deepEqual(released.maskedValues, [REAL]);
    assert.deepEqual(await privacy.finalize('x'), {});
    assert.deepEqual(log, ['finalize']);
  });
});
