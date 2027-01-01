/**
 * Under a Privacy Shield the agent's model reads a helper's prose answer
 * masked: as the helper's model wrote it, every detector hit replaced with
 * `[masked:<type>]`. The answer is interned whole only when the shield cannot
 * vouch for the text (too long, no redactor, a degraded check) or when it is
 * not prose (a kernel directive, connect-prompt markup). A plain tool's result
 * is still interned.
 *
 * Drives the real `AgentRuntime` with a real `LocalHelper` behind a domain
 * tool, and the CLI loopback `ToolDispatchService`. Imported from SOURCE (the barrel resolves to `dist/`, which could be
 * stale). All values are synthetic.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { LlmProvider, LlmRequest, LlmResponse } from '@idaria/llm-provider';
import type { PrivacyShieldService } from '@idaria/plugin-api';
import type { PrivacyTurnHandle } from '../../packages/harness-agent-runtime/src/privacyHandle.js';
import { redactReadableHelperAnswer } from '../../packages/harness-agent-runtime/src/helperReadableAnswer.js';
import { LocalHelper } from '../../packages/harness-agent-runtime/src/localHelper.js';
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import {
  createDomainTool,
  type Askable,
  type DomainTool,
} from '../../packages/harness-agent-runtime/src/tools/domainQueryTool.js';
import { turnContext } from '../../packages/harness-agent-runtime/src/turnContext.js';
import { AgentRuntime, ToolDispatchService } from '../_helpers/kernelBuiltHoldersSrc.js';

const EMAIL = 'erika.mustermann@example.com';
const HELPER_ANSWER = `I have no web search here. From what I know (not checked live), ask ${EMAIL}.`;
const MASKED_ANSWER = 'I have no web search here. From what I know (not checked live), ask [masked:email].';

const usage = { inputTokens: 10, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 };

function toolCall(name: string, input: unknown = {}): LlmResponse {
  return {
    content: [{ type: 'tool_call', id: 'use-0', name, input }],
    finishReason: 'tool_calls',
    providerFinishReason: 'tool_use',
    model: 'test',
    usage,
  } as unknown as LlmResponse;
}

function answer(text: string): LlmResponse {
  return {
    content: [{ type: 'text', text }],
    finishReason: 'stop',
    providerFinishReason: 'end_turn',
    model: 'test',
    usage,
  } as unknown as LlmResponse;
}

function scriptedProvider(responses: readonly LlmResponse[]): { provider: LlmProvider; seen: LlmRequest[] } {
  const seen: LlmRequest[] = [];
  let idx = 0;
  const next = (req: LlmRequest): LlmResponse => {
    seen.push(req);
    const response = responses[idx];
    idx += 1;
    if (!response) throw new Error('scriptedProvider: no scripted response left');
    return response;
  };
  const provider = {
    id: 'anthropic',
    capabilities: {
      tools: true,
      vision: true,
      streaming: true,
      promptCaching: true,
      forcedToolChoice: true,
      parallelToolCalls: true,
    },
    complete: async (req: LlmRequest): Promise<LlmResponse> => next(req),
    stream: (req: LlmRequest) => {
      const response = next(req);
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'final', response };
        },
      };
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  };
  return { provider: provider as unknown as LlmProvider, seen };
}

function toolResultTexts(request: LlmRequest | undefined): string[] {
  const out: string[] = [];
  for (const message of (request?.messages ?? []) as unknown as Array<{ content?: unknown }>) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content as Array<{ type?: string; content?: unknown }>) {
      if (block.type === 'tool_result' && typeof block.content === 'string') out.push(block.content);
    }
  }
  return out;
}

type Redactor = 'ok' | 'missing' | 'degraded';

/** Interns with a recognizable marker; its redactor masks the e-mail. */
function service(redactor: Redactor, interned: string[]): PrivacyShieldService {
  const mask = (text: string): string => text.replaceAll(EMAIL, '[masked:email]');
  return {
    async internToolResultV4({ toolName, rawResult }: { toolName: string; rawResult: string }) {
      interned.push(toolName);
      return { digestText: `«dataset:${toolName}» ${mask(rawResult)}`, datasetId: `ds-${toolName}` };
    },
    async recordBypassedTool() {},
    async recordToolError() {},
    ...(redactor === 'missing'
      ? {}
      : {
          async redactToolErrorText({ text }: { text: string }) {
            return {
              outcome: 'redacted' as const,
              text: mask(text),
              spans: text.includes(EMAIL) ? [{ type: 'email', detector: 'c0-regex' }] : [],
              degraded: redactor === 'degraded',
            };
          },
        }),
    runV4Tool: async () => ({ resultText: '' }),
    helperResultV4: async ({ datasetIds }: { datasetIds: readonly string[] }) => ({
      resultText: `«bridged:${datasetIds.join(',')}»`,
    }),
    takeRenderedAnswerV4: async () => undefined,
    v4ToolSpecs: () => [],
    finalizeTurn: async () => undefined,
  } as unknown as PrivacyShieldService;
}

function localHelper(helperAnswer: string): LocalHelper {
  const sub = scriptedProvider([answer(helperAnswer)]);
  return new LocalHelper({
    name: 'seo',
    provider: sub.provider,
    model: 'claude-haiku',
    maxTokens: 1024,
    maxIterations: 3,
    systemPrompt: 'you are a test',
    tools: [],
  } as ConstructorParameters<typeof LocalHelper>[0]);
}

/** What the agent's model reads of the helper `ask_seo`, which answers `helperAnswer`. */
async function agentReadsHelper(
  helperAnswer: string,
  redactor: Redactor = 'ok',
): Promise<{ text: string; interned: string[] }> {
  return agentReadsTool(
    createDomainTool({ name: 'ask_seo', description: 'SEO', agent: localHelper(helperAnswer), domain: 'test.seo' }),
    redactor,
  );
}

/** What the agent's model reads of the domain tool `tool`. */
async function agentReadsTool(
  tool: DomainTool,
  redactor: Redactor = 'ok',
): Promise<{ text: string; interned: string[] }> {
  const parent = scriptedProvider([toolCall(tool.name, { question: 'Search the web.' }), answer('done')]);
  const interned: string[] = [];
  await new AgentRuntime({
    provider: parent.provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 3,
    domainTools: [tool],
    nativeToolRegistry: new NativeToolRegistry(),
    privacyShield: () => service(redactor, interned),
  } as ConstructorParameters<typeof AgentRuntime>[0]).runTurn({ userMessage: 'Search the web.' });
  return { text: toolResultTexts(parent.seen[1])[0] ?? '', interned };
}

describe("a helper's prose answer under the Privacy Shield", () => {
  it('reaches the agent model as written, with the detector hits masked, not as a digest', async () => {
    const { text, interned } = await agentReadsHelper(HELPER_ANSWER);
    assert.equal(text, MASKED_ANSWER);
    assert.deepEqual(interned, []);
  });

  it('MUTATION CHECK: is interned whole when the shield cannot vouch for the text', async () => {
    for (const redactor of ['missing', 'degraded'] as const) {
      const { text, interned } = await agentReadsHelper(HELPER_ANSWER, redactor);
      assert.ok(text.startsWith('«dataset:ask_seo»'), `${redactor}: ${text}`);
      assert.equal(text.includes(EMAIL), false);
      assert.deepEqual(interned, ['ask_seo']);
    }
    const long = await agentReadsHelper(`${'x '.repeat(6_001)}${EMAIL}`);
    assert.ok(long.text.startsWith('«dataset:ask_seo»'), 'over 12,000 characters');
  });

  it('a plain tool result is still interned', async () => {
    const registry = new NativeToolRegistry();
    registry.register('notes_read', {
      agentId: '@test/tools',
      handler: async () => HELPER_ANSWER,
      spec: {
        name: 'notes_read',
        description: 'test tool',
        input_schema: { type: 'object' as const, properties: {}, required: [] },
      } as never,
      domain: 'test.notes',
    });
    const parent = scriptedProvider([toolCall('notes_read'), answer('done')]);
    const interned: string[] = [];
    await new AgentRuntime({
      provider: parent.provider,
      model: 'test',
      maxTokens: 1024,
      maxToolIterations: 3,
      domainTools: [],
      nativeToolRegistry: registry,
      privacyShield: () => service('ok', interned),
    } as ConstructorParameters<typeof AgentRuntime>[0]).runTurn({ userMessage: 'go' });
    assert.ok(toolResultTexts(parent.seen[1])[0]?.startsWith('«dataset:notes_read»'));
    assert.deepEqual(interned, ['notes_read']);
  });

  it('keeps the unchanged paths: a bridged dataset, a bypassed helper, a top-level MCP grant', async () => {
    // A helper that interned a dataset is bridged by reference.
    const bridging: Askable = {
      ask: async () => {
        turnContext.current()?.helperDatasetSink?.push('ds-1');
        return HELPER_ANSWER;
      },
    };
    const bridged = await agentReadsTool(
      createDomainTool({ name: 'ask_seo', description: 'SEO', agent: bridging, domain: 'test.seo' }),
    );
    assert.equal(bridged.text, '«bridged:ds-1»');
    assert.deepEqual(bridged.interned, []);

    // A helper that ran a bypassed tool passes its narration raw.
    const bypassed: Askable = {
      ask: async () => {
        const flag = turnContext.current()?.helperBypassFlag;
        if (flag) flag.value = true;
        return HELPER_ANSWER;
      },
    };
    const raw = await agentReadsTool(
      createDomainTool({ name: 'ask_seo', description: 'SEO', agent: bypassed, domain: 'test.seo' }),
    );
    assert.equal(raw.text, HELPER_ANSWER);

    // A top-level MCP grant calls its server directly: no helper, interned.
    const grant: DomainTool = {
      ...createDomainTool({
        name: 'mcp_notes',
        description: 'notes',
        agent: { ask: async () => HELPER_ANSWER },
        domain: 'test.mcp',
      }),
      mcpServerId: 'srv-notes',
    };
    const interned = await agentReadsTool(grant);
    assert.ok(interned.text.startsWith('«dataset:mcp_notes»'), interned.text);
    assert.deepEqual(interned.interned, ['mcp_notes']);
  });
});

describe("a helper's prose answer on the CLI loopback dispatch", () => {
  function handle(redactor: Redactor, interned: string[]): PrivacyTurnHandle {
    const svc = service(redactor, interned) as unknown as Record<string, unknown>;
    return {
      internToolResultV4: svc['internToolResultV4'],
      ...(svc['redactToolErrorText'] !== undefined ? { redactToolErrorText: svc['redactToolErrorText'] } : {}),
      checkBypass: () => undefined,
      recordToolError: async () => undefined,
    } as unknown as PrivacyTurnHandle;
  }

  async function cliReads(
    redactor: Redactor,
    runsHelperModel: ((name: string) => boolean) | undefined,
  ): Promise<{ text: string; interned: string[] }> {
    const interned: string[] = [];
    const tool = createDomainTool({
      name: 'ask_seo',
      description: 'SEO',
      agent: { ask: async () => HELPER_ANSWER },
      domain: 'test.seo',
    });
    const result = await new ToolDispatchService({
      nativeTools: new NativeToolRegistry(),
      domainTools: [tool],
      privacy: () => handle(redactor, interned),
      ...(runsHelperModel !== undefined ? { runsHelperModel } : {}),
    }).dispatch('ask_seo', { question: 'Search the web.' });
    return { text: result.content, interned };
  }

  it('reaches the caller masked, as on the in-process dispatch', async () => {
    const { text, interned } = await cliReads('ok', () => true);
    assert.equal(text, MASKED_ANSWER);
    assert.deepEqual(interned, []);
  });

  it('is interned whole when the shield cannot vouch for it, or the host names no helper', async () => {
    for (const redactor of ['missing', 'degraded'] as const) {
      const { text, interned } = await cliReads(redactor, () => true);
      assert.ok(text.startsWith('«dataset:ask_seo»'), `${redactor}: ${text}`);
      assert.deepEqual(interned, ['ask_seo']);
    }
    const noHelper = await cliReads('ok', undefined);
    assert.ok(noHelper.text.startsWith('«dataset:ask_seo»'), noHelper.text);
  });
});

describe('redactReadableHelperAnswer', () => {
  const privacy = {
    redactToolErrorText: async ({ text }: { text: string }) => ({
      outcome: 'redacted' as const,
      text,
      spans: [],
      degraded: false,
    }),
  } as never;

  it('reads prose, never a kernel directive or connect-prompt markup', async () => {
    assert.equal(await redactReadableHelperAnswer(privacy, 'ask_seo', 'No web search here.'), 'No web search here.');
    assert.equal(await redactReadableHelperAnswer(privacy, 'ask_seo', '{"_pendingCanvas":{}}'), undefined);
    assert.equal(
      await redactReadableHelperAnswer(privacy, 'ask_seo', '🔒 The MCP server "Strava" needs authorization'),
      undefined,
    );
    assert.equal(
      await redactReadableHelperAnswer(
        privacy,
        'ask_seo',
        'Connect first.\n<mcp-auth-required serverId="s-1" server="Strava"></mcp-auth-required>',
      ),
      undefined,
    );
  });
});
