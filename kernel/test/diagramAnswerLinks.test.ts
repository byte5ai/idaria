/**
 * A diagram reaches the user once, as the turn's attachment (TLS-16). When
 * the model also writes the render's signed URL into the answer, the kernel
 * takes that copy out of the text, on the buffered and the streaming path.
 *
 * Drives the REAL `AgentRuntime` under the REAL `FactCheckService`; only the
 * model, the diagram tool and the verdicts are scripted. All values are
 * synthetic.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { NativeToolAttachment } from '@idaria/plugin-api';

import { NativeToolRegistry } from '../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import type { LlmProvider, LlmResponse } from '@idaria/llm-provider';

import { REQUEST, doneOf, drain, scriptedModel, text, toolCalls, verifiedTurn } from './_helpers/replayTurnFixture.js';
import { approved } from './_helpers/factCheckVerdictFixtures.js';

const DIAGRAM_URL = 'https://idaria.example/diagrams/dl/default%2F58a6b0f2.png?exp=1796987492&sig=6763ab';
const OTHER_URL = 'https://docs.example/urlaub';
const ANSWER =
  `Hier das Diagramm:\n\n![Ablauf Urlaubsantrag](${DIAGRAM_URL})\n\n` +
  `Details stehen in der [Richtlinie](${OTHER_URL}).`;

function diagramRegistry(): NativeToolRegistry {
  const registry = new NativeToolRegistry();
  let pending: NativeToolAttachment[] = [];
  registry.register('render_diagram', {
    agentId: '@idaria/diagrams',
    handler: () => {
      pending.push({
        kind: 'diagram',
        payload: { url: DIAGRAM_URL, altText: 'Ablauf Urlaubsantrag', diagramKind: 'mermaid', cacheHit: false },
      });
      return Promise.resolve(JSON.stringify({ kind: 'mermaid', url: DIAGRAM_URL, cacheHit: false }));
    },
    spec: {
      name: 'render_diagram',
      description: 'renders a diagram (test)',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    } as never,
    attachmentSink: () => {
      if (pending.length === 0) return undefined;
      const out = pending;
      pending = [];
      return out;
    },
  });
  return registry;
}

/**
 * The scripted model, streaming each answer's text in chunks of `size`
 * characters, so a link arrives split across text deltas.
 */
function chunkingProvider(responses: readonly LlmResponse[], size: number): LlmProvider {
  const { provider } = scriptedModel(responses);
  const stream = provider.stream.bind(provider);
  return {
    ...provider,
    stream: (request: Parameters<LlmProvider['stream']>[0]) => ({
      async *[Symbol.asyncIterator]() {
        for await (const chunk of stream(request)) {
          if (chunk.type === 'final') {
            const textOf = chunk.response.content.flatMap((p) => (p.type === 'text' ? [p.text] : [])).join('');
            for (let i = 0; i < textOf.length; i += size) {
              yield { type: 'text_delta' as const, text: textOf.slice(i, i + size) };
            }
          }
          yield chunk;
        }
      },
    }),
  } as LlmProvider;
}

const EXPECTED = `Hier das Diagramm:\n\nDetails stehen in der [Richtlinie](${OTHER_URL}).`;

describe('a diagram answer carries no copy of the diagram link', () => {
  it('chat(): the image is an attachment and not in the text', async () => {
    const t = verifiedTurn({
      registry: diagramRegistry(),
      responses: [toolCalls(['render_diagram', { kind: 'mermaid', source: 'flowchart LR; A-->B' }]), text(ANSWER)],
      verdicts: [approved()],
    });

    const sa = await t.service.chat(REQUEST);

    // The channel's AI disclosure line may follow the answer.
    assert.ok(sa.text.startsWith(EXPECTED), sa.text);
    assert.ok(!sa.text.includes('diagrams/dl'), sa.text);
    assert.deepEqual(
      (sa.attachments ?? []).map((a) => a.url),
      [DIAGRAM_URL],
    );
  });

  it('chatStream(): done.answer drops the image, the attachment stays', async () => {
    const t = verifiedTurn({
      registry: diagramRegistry(),
      responses: [toolCalls(['render_diagram', { kind: 'mermaid', source: 'flowchart LR; A-->B' }]), text(ANSWER)],
      verdicts: [approved()],
    });

    const done = doneOf(await drain(t.service.chatStream(REQUEST)));

    const answer = done?.answer ?? '';
    assert.ok(answer.startsWith(EXPECTED), answer);
    assert.ok(!answer.includes('diagrams/dl'), answer);
    assert.deepEqual(
      (done?.attachments ?? []).map((a) => a.url),
      [DIAGRAM_URL],
    );
  });

  it('chatStream(): the streamed preview never shows the diagram link', async () => {
    const responses = [toolCalls(['render_diagram', { kind: 'mermaid', source: 'flowchart LR; A-->B' }]), text(ANSWER)];
    const t = verifiedTurn({
      registry: diagramRegistry(),
      responses,
      verdicts: [approved()],
      agentRuntime: { provider: chunkingProvider(responses, 5) },
    });

    // The agent runtime's own stream: what a channel without a fact check streams.
    const events = await drain(t.agentRuntime.chatStream(REQUEST));

    const preview = events.flatMap((e) => (e.type === 'text_delta' ? [e.text] : [])).join('');
    assert.ok(preview.includes('Hier das Diagramm:'), preview);
    assert.ok(preview.includes(`[Richtlinie](${OTHER_URL})`), preview);
    assert.ok(!preview.includes('diagrams/dl'), preview);
    assert.deepEqual(
      (doneOf(events)?.attachments ?? []).map((a) => a.url),
      [DIAGRAM_URL],
    );
  });

  it('a turn without a diagram keeps its answer as written', async () => {
    const t = verifiedTurn({ responses: [text(ANSWER)], verdicts: [approved()] });

    const sa = await t.service.chat(REQUEST);

    assert.ok(sa.text.startsWith(ANSWER), sa.text);
  });
});
