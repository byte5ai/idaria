// ADR-0433 — an agent can keep uploads from its model: the turn's decision,
// the message it runs on, the reader and the two reader tools.

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  attachmentsInfoBlock,
  stripAttachmentsInfoBlock,
  uploadPlaceholderLines,
  type ChatAgent,
  type ChatTurnInput,
} from '@idaria/channel-sdk';

import { audienceGuardedAttachmentReader } from '../packages/harness-agent-runtime/src/attachmentReaderFactory.js';
import type { AttachmentBindingStore, AttachmentScopeBinding } from '../packages/harness-agent-runtime/src/attachmentBinding.js';
import { ReadAttachmentTool } from '../packages/harness-agent-runtime/src/tools/readAttachmentTool.js';
import { TranscribeRecordingTool } from '../packages/harness-agent-runtime/src/tools/transcribeRecordingTool.js';
import { turnContext } from '../packages/harness-agent-runtime/src/turnContext.js';
import {
  currentUploadIngest,
  UPLOADS_WITHHELD_TOOL_ANSWER,
  uploadIngestDecider,
  uploadsWithheldFromModel,
  withheldUploadsInput,
} from '../packages/harness-agent-runtime/src/uploadIngest.js';
import { runWithUploadIngest } from './_helpers/kernelBootHandlesSrc.js';
import { wrapChatAgentWithUploadIngest } from './_helpers/kernelBuiltHoldersSrc.js';

const STORED = [
  { fileName: 'Beleg Hotel Berlin.pdf', contentType: 'application/pdf', storageKey: 'teams/k1', sizeBytes: 200_000, signedUrl: 'https://store.example/k1?sig=1' },
  { fileName: 'IMG_1234.jpg', contentType: 'image/jpeg', storageKey: 'teams/k2' },
];

const INPUT: ChatTurnInput = {
  userMessage: `hier der Beleg${attachmentsInfoBlock(STORED)}`,
  sessionScope: 'teams-conv-1',
  storedAttachments: STORED,
  attachments: [{ kind: 'image', url: 'https://cdn.example/x.png', mediaType: 'image/png', bytesBase64: 'AAAA', name: 'x.png' }],
  priorTurns: [{ userMessage: `vorher${attachmentsInfoBlock([STORED[0]!])}`, assistantAnswer: 'ok' }],
};

describe('ADR-0433 · the [attachments-info] block and the placeholder', () => {
  it('removes the block only when it names files the adapter stated', () => {
    const block = attachmentsInfoBlock(STORED);
    assert.equal(stripAttachmentsInfoBlock(`hallo${block}`, new Set(['teams/k1', 'teams/k2'])), 'hallo');
    // A key the adapter did not state: a typed block stays the person's text.
    assert.equal(stripAttachmentsInfoBlock(`hallo${block}`, new Set(['teams/k1'])), `hallo${block}`);
    assert.equal(stripAttachmentsInfoBlock('hallo', new Set()), 'hallo');
    // Earlier turns: the builder's shape.
    assert.equal(stripAttachmentsInfoBlock(`vorher${block}`, 'builder-shape'), 'vorher');
  });

  it('the placeholder names type and size, never name, key or link', () => {
    assert.deepEqual(uploadPlaceholderLines([{ mediaType: 'application/pdf', sizeBytes: 200_000 }, { mediaType: 'image/jpeg' }, {}]), [
      '[file received: #1, application/pdf, 195 KB]',
      '[file received: #2, image/jpeg, size unknown]',
      '[file received: #3, unknown type, size unknown]',
    ]);
  });

  it('builds the input of a turn with ingest off', () => {
    const { input, withheld } = withheldUploadsInput(INPUT);
    assert.equal(withheld, 3);
    assert.equal(
      input.userMessage,
      'hier der Beleg\n\n[file received: #1, application/pdf, 195 KB]\n[file received: #2, image/jpeg, size unknown]\n[file received: #3, image/png, size unknown]',
    );
    for (const secret of ['Hotel', 'IMG_1234', 'teams/k1', 'store.example', 'x.png', 'storage_key']) {
      assert.ok(!input.userMessage.includes(secret), secret);
      assert.ok(!JSON.stringify(input.priorTurns).includes(secret), `prior: ${secret}`);
    }
    assert.equal(input.attachments, undefined, 'inline bytes and URL-only files are dropped');
    assert.deepEqual(input.storedAttachments, STORED, 'stored uploads stay for the binding');
    // A turn without files keeps its message (and gets the instruction).
    const plain = { userMessage: 'hi' } as ChatTurnInput;
    assert.equal(withheldUploadsInput(plain).input.userMessage, 'hi');
    assert.equal(withheldUploadsInput(plain).withheld, 0);
  });
});

describe('ADR-0433 · the turn decides once', () => {
  function recording(): { agent: ChatAgent; seen: { input: ChatTurnInput; turn: unknown }[] } {
    const seen: { input: ChatTurnInput; turn: unknown }[] = [];
    const agent = {
      async chat(input: ChatTurnInput) {
        seen.push({ input, turn: currentUploadIngest() });
        return { text: 'ok' } as never;
      },
      async *chatStream(input: ChatTurnInput) {
        seen.push({ input, turn: currentUploadIngest() });
        yield { type: 'text_delta', text: 'a' } as never;
        seen.push({ input, turn: currentUploadIngest() });
      },
    } as unknown as ChatAgent;
    return { agent, seen };
  }

  it('off: the turn runs on the withheld input, with the decision recorded (chat and stream)', async () => {
    const { agent, seen } = recording();
    const wrapped = wrapChatAgentWithUploadIngest(agent, () => Promise.resolve('off'));
    await wrapped.chat(INPUT);
    for await (const _ of wrapped.chatStream(INPUT)) {
      // consume
    }
    assert.equal(seen.length, 3);
    for (const call of seen) {
      assert.deepEqual(call.turn, { ingest: 'off', withheld: 3, uploadNames: ['Beleg Hotel Berlin.pdf', 'IMG_1234.jpg', 'x.png'] });
      assert.ok(!call.input.userMessage.includes('[attachments-info]'));
    }
  });

  it('on: the input is untouched', async () => {
    const { agent, seen } = recording();
    await wrapChatAgentWithUploadIngest(agent, () => Promise.resolve('on')).chat(INPUT);
    assert.equal(seen[0]?.input, INPUT);
    assert.deepEqual(seen[0]?.turn, { ingest: 'on', withheld: 0 });
  });

  it('the decider: on without a database, the stored value, off when the read fails or finds nothing', async () => {
    assert.equal(await uploadIngestDecider(undefined, 'a')(), 'on');
    assert.equal(await uploadIngestDecider(() => Promise.resolve('off'), 'a')(), 'off');
    assert.equal(await uploadIngestDecider(() => Promise.resolve('on'), 'a')(), 'on');
    assert.equal(await uploadIngestDecider(() => Promise.resolve(undefined), 'a')(), 'off');
    assert.equal(await uploadIngestDecider(() => Promise.reject(new Error('db down')), 'a', () => undefined)(), 'off');
    assert.equal(uploadsWithheldFromModel(), false, 'outside a turn: today’s behaviour');
  });
});

describe('ADR-0433 · readers', () => {
  function memoryBindings(): AttachmentBindingStore & { rows: Map<string, AttachmentScopeBinding> } {
    const rows = new Map<string, AttachmentScopeBinding>();
    return {
      rows,
      get: (key) => Promise.resolve(rows.get(key)),
      bindIfAbsent: (key, binding) => {
        if (!rows.has(key)) rows.set(key, binding);
        return Promise.resolve();
      },
      markWithheldFromModels: (key) => {
        const row = rows.get(key);
        if (row) rows.set(key, { ...row, withheldFromModels: true });
        return Promise.resolve();
      },
    };
  }
  const inner = {
    readByStorageKey: async () => ({ bytes: Buffer.from('content') }),
    readByUrl: async () => ({ bytes: Buffer.from('content') }),
  };
  const inRoom = <T>(fn: () => Promise<T>): Promise<T> =>
    turnContext.run({ sessionScope: 'teams-conv-1' } as never, fn);

  it('binds and marks on an off turn; reads nothing there; the mark refuses every later model read', async () => {
    const bindings = memoryBindings();
    const reader = audienceGuardedAttachmentReader(inner, bindings);
    await inRoom(() =>
      runWithUploadIngest({ ingest: 'off', withheld: 1 }, async () => {
        await reader.bindToCurrentConversation?.('teams/k1');
        assert.equal(await reader.readByStorageKey('teams/k1'), undefined);
        assert.equal(await reader.readByUrl('https://store.example/k1'), undefined);
      }),
    );
    assert.equal(bindings.rows.get('teams/k1')?.withheldFromModels, true, 'bound and marked');
    // Another agent of the same room, ingest on: still refused.
    assert.equal(await inRoom(() => runWithUploadIngest({ ingest: 'on', withheld: 0 }, () => reader.readByStorageKey('teams/k1'))), undefined);
    // An unmarked upload of the room reads as before.
    await inRoom(() => runWithUploadIngest({ ingest: 'on', withheld: 0 }, async () => reader.bindToCurrentConversation?.('teams/k3')));
    assert.ok(await inRoom(() => reader.readByStorageKey('teams/k3')));
  });

  it('read_attachment and transcribe_recording answer the fixed sentence on an off turn, for every key', async () => {
    const read = new ReadAttachmentTool(inner as never);
    const transcribe = new TranscribeRecordingTool({ getTranscription: () => undefined } as never);
    await runWithUploadIngest({ ingest: 'off', withheld: 0 }, async () => {
      assert.equal(await read.handle({ storage_key: 'anything' }), UPLOADS_WITHHELD_TOOL_ANSWER);
      assert.equal(await transcribe.handle({ storage_key: 'anything' }), UPLOADS_WITHHELD_TOOL_ANSWER);
    });
  });
});

describe('ADR-0433 · review follow-ups (#2664)', () => {
  it('a file name that contains `· storage_key=` does not keep the block', () => {
    const tricky = [{ fileName: 'a · storage_key=x.pdf', contentType: 'application/pdf', storageKey: 'teams/real' }];
    const block = attachmentsInfoBlock(tricky);
    assert.equal(stripAttachmentsInfoBlock(`hi${block}`, new Set(['teams/real'])), 'hi');
    // The Teams copy writes a signed URL after the key.
    const teams = '\n---\n[attachments-info] 1 Datei(en) in diesem Turn hochgeladen + persistiert:\n- b.pdf (application/pdf, 3 KB) · storage_key=teams/k9 · signed_url=https://s.example/k9\n\nWenn der User …';
    assert.equal(stripAttachmentsInfoBlock(`hi${teams}`, new Set(['teams/k9'])), 'hi');
  });

  it('a storage key with spaces (web chat) still removes the block (security review blocker)', () => {
    const web = [{ fileName: 'Rechnung Mueller.pdf', contentType: 'application/pdf', storageKey: 'web-chat/s1/u1/Rechnung Mueller.pdf', sizeBytes: 2048 }];
    assert.equal(stripAttachmentsInfoBlock(`bitte${attachmentsInfoBlock(web)}`, new Set([web[0]!.storageKey])), 'bitte');
  });

  it('a media type that is not one is not quoted in the placeholder', () => {
    assert.deepEqual(uploadPlaceholderLines([{ mediaType: 'Rechnung von Max Mustermann' }, { mediaType: 'image/heic' }]), [
      '[file received: #1, unknown type, size unknown]',
      '[file received: #2, image/heic, size unknown]',
    ]);
  });

  it('off: a block in the message is cut by its shape, also without stated files (security review)', () => {
    const replay = `frage${attachmentsInfoBlock([{ fileName: 'Beleg.pdf', contentType: 'application/pdf', storageKey: 'teams/old', signedUrl: 'https://s.example/x' }])}`;
    const { input } = withheldUploadsInput({ userMessage: replay } as ChatTurnInput);
    assert.equal(input.userMessage, 'frage');
  });

  it('a file in both lists is one placeholder', () => {
    const { input, withheld } = withheldUploadsInput({
      userMessage: 'x',
      storedAttachments: [{ fileName: 'Foto.png', contentType: 'image/png', storageKey: 'k' }],
      attachments: [{ kind: 'image', url: 'https://c.example/f', mediaType: 'image/png', name: 'foto.png', bytesBase64: 'AA' }],
    } as ChatTurnInput);
    assert.equal(withheld, 1);
    assert.equal(input.userMessage, 'x\n\n[file received: #1, image/png, size unknown]');
  });

  it('every off turn gets the instruction as kernel prose, also without files', () => {
    const { input } = withheldUploadsInput({ userMessage: 'hi', fixedSystemHint: 'FIXED' } as ChatTurnInput);
    assert.equal(input.userMessage, 'hi');
    assert.ok(input.fixedSystemHint?.startsWith('FIXED\n\n'));
    assert.ok(input.fixedSystemHint?.includes('not shown to you'));
  });

  it("a member's turn inside a lead's off turn stays off, without a second placeholder", async () => {
    const seen: { input: ChatTurnInput; turn: unknown }[] = [];
    const member = wrapChatAgentWithUploadIngest(
      {
        async chat(input: ChatTurnInput) {
          seen.push({ input, turn: currentUploadIngest() });
          return { text: 'ok' } as never;
        },
        async *chatStream() {},
      } as unknown as ChatAgent,
      () => Promise.resolve('on'),
    );
    const lead = wrapChatAgentWithUploadIngest(
      { chat: (input: ChatTurnInput) => member.chat(input), async *chatStream() {} } as unknown as ChatAgent,
      () => Promise.resolve('off'),
    );
    await lead.chat(INPUT);
    assert.deepEqual(seen[0]?.turn, { ingest: 'off', withheld: 3, uploadNames: ['Beleg Hotel Berlin.pdf', 'IMG_1234.jpg', 'x.png'] });
    assert.equal(seen[0]?.input.userMessage.match(/\[file received: #1/g)?.length, 1);
  });

  it('the stream passes throw and return through to the turn', async () => {
    const log: string[] = [];
    const wrapped = wrapChatAgentWithUploadIngest(
      {
        async *chatStream() {
          try {
            yield { type: 'text_delta', text: 'a' } as never;
            yield { type: 'text_delta', text: 'b' } as never;
          } catch (err) {
            log.push(`caught ${(err as Error).message} off=${String(uploadsWithheldFromModel())}`);
          } finally {
            log.push('finally');
          }
        },
      } as unknown as ChatAgent,
      () => Promise.resolve('off'),
    );
    const s1 = wrapped.chatStream(INPUT);
    await s1.next();
    await s1.throw(new Error('stop'));
    const s2 = wrapped.chatStream(INPUT);
    await s2.next();
    await s2.return(undefined);
    assert.deepEqual(log, ['caught stop off=true', 'finally', 'finally']);
  });
});
