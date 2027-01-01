/**
 * #1976 / #1978 — the attachment tools and the auto-ingest drops, driven
 * through the real `AgentRuntime`.
 *
 * #1976: `read_attachment` and `transcribe_recording` are offered only
 * on a turn that can read a stored upload: one that states its own, or one in
 * a chat that already holds one. The not-found answer never sends the user to
 * re-upload or to internal markup.
 *
 * #1978: every attachment auto-ingest cannot read leaves an
 * `[attachment-not-ingested]` block with a plain reason; a corrupt XLSX never
 * hands the library's error text to the model.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { LlmProvider, LlmRequest, LlmResponse } from '@idaria/llm-provider';
import {
  type AttachmentReader,
  kernelCapabilityGrantId,
  NativeToolRegistry,
  parseXlsx,
  ReadAttachmentTool,
  TRANSCRIBE_RECORDING_TOOL_NAME,
  today,
  transcribeRecordingToolSpec,
  turnContext,
  turnMayCarryUploads,
} from '@idaria/orchestrator';

import { cliTurnToolCallContext, inCliToolCall } from './_helpers/cliToolCallBinding.js';
import { AgentRuntime } from './_helpers/kernelBuiltHolders.js';

function recordingProvider(requests: LlmRequest[]): LlmProvider {
  const response: LlmResponse = {
    content: [{ type: 'text', text: 'ok' }],
    finishReason: 'stop',
    providerFinishReason: 'end_turn',
    model: 'test',
    usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
  };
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
    complete: (req: LlmRequest): Promise<LlmResponse> => {
      requests.push(req);
      return Promise.resolve(response);
    },
    stream: () => {
      throw new Error('not used');
    },
    classifyError: () => ({ retryable: false, kind: 'other' as const }),
  } as unknown as LlmProvider;
}

function reader(files: Record<string, { bytes: Buffer; contentType: string }>): AttachmentReader {
  return {
    readByStorageKey: (key: string) => Promise.resolve(files[key]),
    readByUrl: () => Promise.resolve(undefined),
  };
}

function agentRuntime(
  requests: LlmRequest[],
  attachmentReader: AttachmentReader,
  nativeToolRegistry = new NativeToolRegistry(),
): AgentRuntime {
  return new AgentRuntime({
    provider: recordingProvider(requests),
    model: 'test',
    maxTokens: 256,
    maxToolIterations: 2,
    domainTools: [],
    nativeToolRegistry,
    attachmentReader,
    // AGT-22 — `transcribe_recording` is held only through its capability.
    grantedPluginIds: [kernelCapabilityGrantId('transcription')],
  } as unknown as ConstructorParameters<typeof AgentRuntime>[0]);
}

/** The registration the agent runtime plugin makes (plugin.ts), with a stub handler. */
function withTranscription(): NativeToolRegistry {
  const registry = new NativeToolRegistry();
  registry.register(TRANSCRIBE_RECORDING_TOOL_NAME, {
    handler: () => Promise.resolve('transcript'),
    spec: transcribeRecordingToolSpec,
    isAvailable: () => turnMayCarryUploads(),
  });
  return registry;
}

const TEAMS_ORIGIN = {
  channelType: 'teams',
  scope: { kind: 'personal', userId: 'u1' },
} as const;

function firstUserText(req: LlmRequest | undefined): string {
  const first = req?.messages[0];
  if (!first) return '';
  if (typeof first.content === 'string') return first.content;
  return first.content.map((p) => (p.type === 'text' ? p.text : '')).join('');
}

function toolNames(req: LlmRequest | undefined): string[] {
  return (req?.tools ?? []).map((t) => (t as { name: string }).name);
}

describe('#1976 — read_attachment only where an upload can exist', () => {
  it('the web chat (no origin) is not offered read_attachment', async () => {
    const requests: LlmRequest[] = [];
    await agentRuntime(requests, reader({})).runTurn({
      userMessage: 'Lies den Anhang gibtesnicht.txt',
      sessionScope: 's1976-web',
    });
    assert.ok(!toolNames(requests[0]).includes('read_attachment'));
  });

  it('#2336 — a web-chat turn that states its own uploads is offered read_attachment', async () => {
    const requests: LlmRequest[] = [];
    await agentRuntime(requests, reader({})).runTurn({
      userMessage: 'Lies den Anhang',
      sessionScope: 's2336-web',
      storedAttachments: [
        { fileName: 'a.pdf', contentType: 'application/pdf', storageKey: 'web-chat/s2336-web/u/a.pdf' },
      ],
    } as unknown as Parameters<AgentRuntime['runTurn']>[0]);
    assert.ok(toolNames(requests[0]).includes('read_attachment'));
  });

  it('a channel turn that states a stored upload is offered read_attachment', async () => {
    const requests: LlmRequest[] = [];
    await agentRuntime(requests, reader({})).runTurn({
      userMessage: 'Lies den Anhang',
      sessionScope: 'offer-teams',
      userId: 'u1',
      origin: TEAMS_ORIGIN,
      storedAttachments: [{ fileName: 'a.pdf', contentType: 'application/pdf', storageKey: 'teams/a.pdf' }],
    } as unknown as Parameters<AgentRuntime['runTurn']>[0]);
    assert.ok(toolNames(requests[0]).includes('read_attachment'));
  });

  it('a channel turn without a stored upload is not offered the attachment tools', async () => {
    // Telegram hands images over inline and reports every other file as
    // unreadable: no storage key ever reaches the kernel.
    for (const turn of [
      { origin: { channelType: 'telegram', scope: { kind: 'personal', userId: 'tg-1' } } },
      { origin: TEAMS_ORIGIN },
      // An older channel plugin: no origin, only its user.
      { channelIdentity: { channelKind: 'telegram', channelUserId: 'tg-1' } },
    ]) {
      const requests: LlmRequest[] = [];
      await agentRuntime(requests, reader({}), withTranscription()).runTurn({
        userMessage: 'Can you tell me the total amount on this invoice?',
        sessionScope: 'offer-no-upload',
        userId: 'tg-1',
        ...turn,
      } as unknown as Parameters<AgentRuntime['runTurn']>[0]);
      const names = toolNames(requests[0]);
      assert.ok(!names.includes('read_attachment'), JSON.stringify(turn));
      assert.ok(!names.includes(TRANSCRIBE_RECORDING_TOOL_NAME), JSON.stringify(turn));
    }
  });

  it('a later turn in a chat that holds a readable upload is offered them again', async () => {
    const asked: (string | undefined)[] = [];
    const holding = (held: boolean): AttachmentReader => ({
      ...reader({}),
      chatHasReadableUpload: (sessionScope) => {
        asked.push(sessionScope);
        return Promise.resolve(held);
      },
    });
    const offered = async (held: boolean): Promise<string[]> => {
      const requests: LlmRequest[] = [];
      await agentRuntime(requests, holding(held), withTranscription()).runTurn({
        userMessage: 'Lies die Datei von vorhin noch einmal',
        sessionScope: 'offer-earlier',
        userId: 'u1',
        origin: TEAMS_ORIGIN,
      } as unknown as Parameters<AgentRuntime['runTurn']>[0]);
      return toolNames(requests[0]);
    };
    const withUpload = await offered(true);
    assert.ok(withUpload.includes('read_attachment'));
    assert.ok(withUpload.includes(TRANSCRIBE_RECORDING_TOOL_NAME));
    const without = await offered(false);
    assert.ok(!without.includes('read_attachment'));
    assert.ok(!without.includes(TRANSCRIBE_RECORDING_TOOL_NAME));
    assert.deepEqual(asked, ['offer-earlier', 'offer-earlier']);
  });

  it('the channel type alone decides nothing, on either carrier', async () => {
    assert.equal(turnMayCarryUploads(), false, 'outside a turn: no');
    const turnOn = (channelType: string) =>
      ({ userMessage: 'x', origin: { channelType, scope: { kind: 'chat', chatId: 'c-1' } } }) as never;
    assert.equal(await inCliToolCall('a', turnOn('teams'), () => turnMayCarryUploads()), false);
    assert.equal(await inCliToolCall('a', turnOn('telegram'), () => turnMayCarryUploads()), false);
    const inTurn = (fields: object): boolean =>
      turnContext.runScoped({ turnId: 't', turnDate: today(), ...fields }, () => turnMayCarryUploads());
    assert.equal(inTurn({}), false);
    assert.equal(inTurn({ turnUploadKeys: new Set(['k']) }), true);
    assert.equal(inTurn({ chatHasStoredUpload: true }), true);
  });

  it('a subscription-CLI turn lists its tools with the same facts', async () => {
    const listedWith = async (input: object, held: boolean): Promise<boolean | undefined> => {
      let offered: boolean | undefined;
      await cliTurnToolCallContext(
        'a',
        { userMessage: 'x', sessionScope: 'offer-cli', ...input } as never,
        { chatHasReadableUpload: () => Promise.resolve(held) },
        () => {
          offered = turnMayCarryUploads();
        },
      );
      return offered;
    };
    assert.equal(await listedWith({}, false), false);
    assert.equal(await listedWith({}, true), true);
    const stated = [{ fileName: 'memo.m4a', contentType: 'audio/mp4', storageKey: 'teams/memo.m4a' }];
    assert.equal(await listedWith({ storedAttachments: stated }, false), true);
  });

  it('a subscription-CLI turn without tools does not ask its chat', async () => {
    let asked = 0;
    let listed = 0;
    // Such a turn has no loopback server, which is all the helper waits for.
    await assert.rejects(
      cliTurnToolCallContext(
        'a',
        { userMessage: 'x', sessionScope: 'offer-cli', toolsOff: true } as never,
        {
          chatHasReadableUpload: () => {
            asked += 1;
            return Promise.resolve(true);
          },
        },
        () => {
          listed += 1;
        },
      ),
      /built no loopback server/,
    );
    assert.equal(listed, 0);
    assert.equal(asked, 0);
  });

  it('not found: no re-upload request, no internal markup', async () => {
    const tool = new ReadAttachmentTool(reader({}));
    const result = await tool.handle({ storage_key: 'gibtesnicht.txt' });
    assert.match(result, /^Error: no uploaded file/);
    assert.ok(!result.includes('[attachments-info]'));
    assert.ok(!/upload it again|re-upload|noch einmal/i.test(result));
  });
});

describe('#1978 — every dropped attachment leaves a visible block', () => {
  const manifest =
    'Was steht in den Dateien?\n\n' +
    '[attachments-info] 3 Datei(en) in diesem Turn hochgeladen + persistiert:\n' +
    '- broken.pdf (application/pdf, 1 KB) · storage_key=uploads/broken.pdf\n' +
    '- deck.pptx (application/vnd.openxmlformats-officedocument.presentationml.presentation, 1 KB) · storage_key=uploads/deck.pptx\n' +
    '- gone.docx (application/vnd.openxmlformats-officedocument.wordprocessingml.document, 1 KB) · storage_key=uploads/gone.docx';

  it('damaged, unsupported and missing files each get a plain reason', async () => {
    const requests: LlmRequest[] = [];
    await agentRuntime(
      requests,
      reader({
        'uploads/broken.pdf': { bytes: Buffer.from('not a pdf at all'), contentType: 'application/pdf' },
        'uploads/deck.pptx': {
          bytes: Buffer.from('PK'),
          contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        },
      }),
    ).runTurn({
      userMessage: manifest,
      // ADR-0178: the kernel ingests only what the channel adapter states.
      storedAttachments: [
        { fileName: 'broken.pdf', contentType: 'application/pdf', storageKey: 'uploads/broken.pdf' },
        {
          fileName: 'deck.pptx',
          contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          storageKey: 'uploads/deck.pptx',
        },
        {
          fileName: 'gone.docx',
          contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          storageKey: 'uploads/gone.docx',
        },
      ],
      sessionScope: 's1978',
      userId: 'u1',
    } as unknown as Parameters<AgentRuntime['runTurn']>[0]);
    const text = firstUserText(requests[0]);
    assert.ok(text.includes('[attachment-not-ingested: broken.pdf]'), text);
    assert.ok(text.includes('the file is damaged or unreadable'), text);
    assert.ok(text.includes('[attachment-not-ingested: deck.pptx]'), text);
    assert.ok(text.includes('the file type is not supported'), text);
    assert.ok(text.includes('[attachment-not-ingested: gone.docx]'), text);
    assert.ok(text.includes('the file was not found in storage'), text);
    // The technical detail stays in the server log.
    assert.ok(!text.includes('extraction failed'), text);
    assert.ok(!text.includes('contentType='), text);
  });

  it('a corrupt XLSX states a plain reason, never the jszip text', async () => {
    const result = await parseXlsx(Buffer.from('this is not a zip file'));
    assert.equal(result.ok, false);
    assert.ok(!result.ok && result.reason === 'the file is damaged or unreadable (not a valid XLSX workbook)');
    assert.ok(!result.ok && !/jszip|central directory|https?:/i.test(result.reason));
  });
});

describe('#3238 — a web-chat recording goes to transcribe_recording, not to a "not processed" block', () => {
  const memo = {
    fileName: 'voice-memo.m4a',
    contentType: 'audio/mp4',
    storageKey: 'web-chat/s3238/u/voice-memo.m4a',
  };

  function countingReader(reads: string[]): AttachmentReader {
    return {
      readByStorageKey: (key: string) => {
        reads.push(key);
        return Promise.resolve({ bytes: Buffer.from('m4a'), contentType: 'audio/mp4' });
      },
      readByUrl: () => Promise.resolve(undefined),
    };
  }

  async function runWebTurn(registry: NativeToolRegistry, reads: string[]): Promise<LlmRequest | undefined> {
    const requests: LlmRequest[] = [];
    await agentRuntime(requests, countingReader(reads), registry).runTurn({
      userMessage: 'What does the person want in this voice message?',
      sessionScope: 's3238',
      storedAttachments: [memo],
    } as unknown as Parameters<AgentRuntime['runTurn']>[0]);
    return requests[0];
  }

  it('with transcribe_recording offered: no block, and the ingest does not load the recording', async () => {
    const reads: string[] = [];
    const request = await runWebTurn(withTranscription(), reads);
    assert.ok(toolNames(request).includes(TRANSCRIBE_RECORDING_TOOL_NAME));
    const text = firstUserText(request);
    assert.ok(!text.includes('[attachment-not-ingested: voice-memo.m4a]'), text);
    assert.deepEqual(reads, []);
  });

  it('without transcription the recording still gets the plain "not supported" block', async () => {
    const reads: string[] = [];
    const request = await runWebTurn(new NativeToolRegistry(), reads);
    assert.ok(!toolNames(request).includes(TRANSCRIBE_RECORDING_TOOL_NAME));
    const text = firstUserText(request);
    assert.ok(text.includes('[attachment-not-ingested: voice-memo.m4a]'), text);
    assert.ok(text.includes('the file type is not supported'), text);
  });
});
