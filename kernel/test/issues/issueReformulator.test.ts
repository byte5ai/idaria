import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { LlmProvider, LlmRequest } from '@idaria/llm-provider';
import {
  IssueReformulationError,
  reformulateIssue,
} from '../../src/issues/issueReformulator.js';

function providerReturning(text: string): LlmProvider {
  return {
    id: 'fake',
    capabilities: {},
    complete: () =>
      Promise.resolve({
        content: [{ type: 'text', text }],
        finishReason: 'stop',
        model: 'm',
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    stream: () => {
      throw new Error('not used');
    },
    classifyError: () => ({ kind: 'unknown', retryable: false }),
  } as unknown as LlmProvider;
}

function providerRecording(messages: string[]): LlmProvider {
  const answering = providerReturning('{"title":"t","body":"b"}');
  return {
    ...answering,
    complete: (request: LlmRequest) => {
      messages.push(JSON.stringify(request.messages));
      return answering.complete(request);
    },
  } as LlmProvider;
}

function providerThrowing(): LlmProvider {
  return {
    id: 'fake',
    capabilities: {},
    complete: () => Promise.reject(new Error('boom')),
    stream: () => {
      throw new Error('not used');
    },
    classifyError: () => ({ kind: 'unknown', retryable: false }),
  } as unknown as LlmProvider;
}

describe('reformulateIssue', () => {
  it('parses a plain JSON object', async () => {
    const result = await reformulateIssue({
      provider: providerReturning('{"title":"Fix the crash","body":"## Summary\\nIt crashes."}'),
      model: 'm',
      rawText: 'app stürzt ab',
      category: 'bug',
      diagnosticsAttached: false,
    });
    assert.equal(result.title, 'Fix the crash');
    assert.match(result.body, /Summary/);
  });

  it('parses a fenced JSON object', async () => {
    const result = await reformulateIssue({
      provider: providerReturning(
        '```json\n{"title":"Add dark mode","body":"## Summary\\nPlease."}\n```',
      ),
      model: 'm',
      rawText: 'dark mode bitte',
      category: 'feature',
      diagnosticsAttached: false,
    });
    assert.equal(result.title, 'Add dark mode');
  });

  it('throws on malformed output', async () => {
    await assert.rejects(
      () =>
        reformulateIssue({
          provider: providerReturning('sorry, I cannot do that'),
          model: 'm',
          rawText: 'x',
          category: 'improvement',
          diagnosticsAttached: false,
        }),
      IssueReformulationError,
    );
  });

  it('tells the model about an attached diagnostics block, and only then', async () => {
    const messages: string[] = [];
    const provider = providerRecording(messages);
    const note = { provider, model: 'm', rawText: 'Die Fehler hänge ich an.', category: 'bug' as const };
    await reformulateIssue({ ...note, diagnosticsAttached: true });
    await reformulateIssue({ ...note, diagnosticsAttached: false });
    assert.match(messages[0]!, /"Diagnostics\\*" block .* is appended .*never ask for them/);
    assert.doesNotMatch(messages[1]!, /Diagnostics|appended/);
    for (const message of messages) assert.match(message, /Die Fehler hänge ich an\./);
  });

  it('wraps a provider failure', async () => {
    await assert.rejects(
      () =>
        reformulateIssue({
          provider: providerThrowing(),
          model: 'm',
          rawText: 'x',
          category: 'bug',
          diagnosticsAttached: false,
        }),
      IssueReformulationError,
    );
  });
});
