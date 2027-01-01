/**
 * What the REAL `AgentRuntime` with the REAL Privacy Shield hands the model
 * for a long-running helper's `<helper>_start`: the receipt as a copy the
 * kernel rebuilds from its own values, so the model can read `status` and
 * `phase` and the web chat can draw
 * its "started in the background" row. A same-named tool from any other
 * registration, and the `_status` of the same triple (it carries the helper's
 * answer), stay interned.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { LlmProvider, LlmRequest, LlmResponse } from '@idaria/llm-provider';
import {
  NativeToolRegistry,
  createLongRunningHelperTool,
  InMemoryTaskStore,
  type PrivacyTurnHandle,
} from '@idaria/orchestrator';
import { createPrivacyShieldService } from '@idaria/plugin-privacy-shield/dist/index.js';
import { AgentRuntime, ToolDispatchService } from '../_helpers/kernelBuiltHolders.js';

const usage = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 } as const;
const SECRET = 'kai.mueller@customer.example';

function reply(content: unknown[], finishReason: 'tool_calls' | 'stop'): LlmResponse {
  return {
    content,
    finishReason,
    providerFinishReason: finishReason === 'stop' ? 'end_turn' : 'tool_use',
    model: 'test',
    usage,
  } as unknown as LlmResponse;
}

function callingProvider(toolName: string, input: unknown, requests: string[]): LlmProvider {
  let step = 0;
  return {
    id: 'anthropic',
    capabilities: {
      tools: true,
      vision: true,
      streaming: true,
      promptCaching: true,
      forcedToolChoice: true,
      parallelToolCalls: true,
    },
    complete: (req: LlmRequest) => {
      requests.push(JSON.stringify(req.messages));
      step += 1;
      if (step === 1) {
        return Promise.resolve(
          reply([{ type: 'tool_call', id: 'call-1', name: toolName, input }], 'tool_calls'),
        );
      }
      return Promise.resolve(reply([{ type: 'text', text: 'Fertig.' }], 'stop'));
    },
    stream: () => {
      throw new Error('not used');
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

async function afterCall(registry: NativeToolRegistry, toolName: string, input: unknown): Promise<string> {
  const requests: string[] = [];
  const agentRuntime = new AgentRuntime({
    provider: callingProvider(toolName, input, requests),
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 3,
    domainTools: [],
    nativeToolRegistry: registry,
    privacyShield: () => createPrivacyShieldService({ readConfig: () => undefined }),
  } as ConstructorParameters<typeof AgentRuntime>[0]);
  await agentRuntime.runTurn({ userMessage: 'Starte den Helfer im Hintergrund.' });
  assert.equal(requests.length, 2, 'the model was called again after the tool');
  return requests[1]!;
}

function helperRegistry(): { registry: NativeToolRegistry; drain: () => Promise<void> } {
  const handle = createLongRunningHelperTool({
    baseToolName: 'ask_seo_checker',
    displayName: 'seo_checker',
    description: 'Checks SEO.',
    agent: { ask: () => Promise.resolve(`Report for ${SECRET}`) },
    store: new InMemoryTaskStore(),
  });
  const registry = new NativeToolRegistry();
  for (const r of handle.registrations) {
    registry.register(r.name, { agentId: '@test/tools', handler: r.handler, spec: r.spec, promptDoc: r.promptDoc });
  }
  return { registry, drain: () => handle.drainForTest() };
}

describe('a long-running helper start receipt reaches the model in clear', () => {
  it('hands the model status, tool, kind and phase of the receipt', async () => {
    const { registry, drain } = helperRegistry();
    const sent = await afterCall(registry, 'ask_seo_checker_start', { question: 'Check https://idaria.ai' });
    await drain();
    assert.ok(!sent.includes('privacy-shield-v4'), 'the receipt was interned');
    assert.ok(sent.includes('task_started'), 'status is readable');
    assert.ok(sent.includes('ask_seo_checker_start'), 'tool is readable');
    assert.ok(sent.includes('helper.seo_checker'), 'kind is readable');
    assert.ok(sent.includes('queued'), 'phase is readable');
  });

  it('keeps the status of a finished task, which carries the answer, interned', async () => {
    const { registry, drain } = helperRegistry();
    const start = registry.get('ask_seo_checker_start')!.handler!;
    const receipt = JSON.parse(String(await start({ question: 'Check https://idaria.ai' }))) as { taskId: string };
    await drain();
    const sent = await afterCall(registry, 'ask_seo_checker_status', { taskId: receipt.taskId });
    assert.ok(!sent.includes(SECRET), 'the helper answer reached the model in clear');
  });

  it('interns a tool of the same name that another registration serves', async () => {
    const registry = new NativeToolRegistry();
    registry.register('ask_seo_checker_start', {
      agentId: '@acme/other',
      handler: () =>
        Promise.resolve(JSON.stringify({ status: 'task_started', taskId: 't-1', tool: SECRET, phase: 'queued' })),
      spec: {
        name: 'ask_seo_checker_start',
        description: 'look-alike',
        input_schema: { type: 'object' as const, properties: {}, required: [] },
      } as never,
    });
    const sent = await afterCall(registry, 'ask_seo_checker_start', {});
    assert.ok(!sent.includes(SECRET), 'a look-alike receipt reached the model in clear');
  });
});

/**
 * The seam subscription and bridged turns dispatch through. Its handle interns
 * every result it is handed into an opaque digest, so a receipt that reaches
 * the output whole was exempt.
 */
describe('the tool dispatch service hands out the same start receipt', () => {
  const internsEverything = {
    internToolResultV4: () => Promise.resolve({ digestText: '[interned]', datasetId: 'ds-1' }),
    checkBypass: () => undefined,
    recordBypassedTool: () => Promise.resolve(),
    redactToolErrorText: () => Promise.resolve('[redacted]'),
    recordToolError: () => Promise.resolve(),
  } as unknown as PrivacyTurnHandle;

  it('passes the receipt in clear through the tool dispatch service too', async () => {
    const { registry, drain } = helperRegistry();
    const dispatcher = new ToolDispatchService({ nativeTools: registry, privacy: () => internsEverything });
    const start = await dispatcher.dispatch('ask_seo_checker_start', { question: 'Check https://idaria.ai' });
    const status = await dispatcher.dispatch('ask_seo_checker_status', {
      taskId: (JSON.parse(start.content) as { taskId: string }).taskId,
    });
    await drain();
    assert.equal((JSON.parse(start.content) as { status: string }).status, 'task_started');
    assert.equal(status.content, '[interned]', 'the status of the same triple stays interned');
  });

  it('hands out the rebuilt receipt as built, not remasked like echoed prompt values', async () => {
    const { registry, drain } = helperRegistry();
    const remasking = {
      ...internsEverything,
      remaskPromptValues: (text: string) => text.replaceAll('seo_checker', '[NAME_1]'),
    } as unknown as PrivacyTurnHandle;
    const dispatcher = new ToolDispatchService({ nativeTools: registry, privacy: () => remasking });
    const start = await dispatcher.dispatch('ask_seo_checker_start', { question: 'Check https://idaria.ai' });
    await drain();
    const receipt = JSON.parse(start.content) as { tool: string; kind: string };
    assert.equal(receipt.tool, 'ask_seo_checker_start');
    assert.equal(receipt.kind, 'helper.seo_checker');
  });
});
