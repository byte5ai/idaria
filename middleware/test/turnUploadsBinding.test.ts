/**
 * ADR-0415 — the pieces around `turnUploads@1`:
 *  - the kernel's record of a turn that answers a person (`uploadTurnFactsOf`);
 *  - the binding records sender, message and file only inside such a turn,
 *    for the same room, and a released binding is gone for `read_attachment`;
 *  - `readByUrl` refuses links into the instance's own object store
 *    (ADR-0178 drift from the #2625 review);
 *  - the manifest declaration, the update reason `adds_turn_uploads`, the
 *    signatures, the two instance settings and the retention sweep.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  ATTACHMENT_URL_MAX_REDIRECTS,
  audienceGuardedAttachmentReader,
  createAttachmentKeyCheck,
  createAttachmentReader,
  ownStoreUrlMatcher,
} from '../packages/harness-agent-runtime/src/attachmentReaderFactory.js';
import { urlNamesInternalHost } from '../src/services/ssrfGuard.js';
import {
  cleanUploadFileName,
  normaliseMediaType,
  type AttachmentBindingStore,
  type AttachmentScopeBinding,
  type AttachmentUploadFacts,
} from '../packages/harness-agent-runtime/src/attachmentBinding.js';
import { freezeAgentTurnIdentity, turnContext } from '../packages/harness-agent-runtime/src/turnContext.js';
import type { AttachmentReader } from '../packages/harness-agent-runtime/src/tools/readAttachmentTool.js';
import { uploadTurnFactsOf } from '../packages/harness-agent-runtime/src/uploadTurnFacts.js';
import {
  attestationOf,
} from '../packages/harness-agent-runtime/src/attestedChannelTurn.js';
import { installConsultationRuns } from '../packages/harness-agent-runtime/src/consultation/consultationScope.js';
import { updateConfirmationReasons } from '../src/plugins/blueprintUpdateConfirmation.js';
import { addsTurnUploads, parseTurnUploadsDeclaration } from '../src/turnUploads/declaration.js';
import { canonicalMediaType, detectMediaType } from '../src/turnUploads/mediaSignature.js';
import type { ExpiredUploadRow, TurnUploadAuditRow, TurnUploadStore } from '../src/turnUploads/store.js';
import {
  cachedTurnUploadSettings,
  readTurnUploadSettings,
  sweepTurnUploads,
  TURN_UPLOAD_SETTINGS_TTL_MS,
} from '../src/turnUploads/wiring.js';
import type { Plugin } from '../src/api/admin-v1.js';
import { openAgentTurn, runWithChannelAttestation } from './_helpers/kernelBootHandlesSrc.js';

// #2697 — the consultation opener is a boot handle; this test process takes it.
const runAsConsultation = installConsultationRuns();

const SCOPE = 'personal:teams-user-1';
const CHANNEL_INPUT = {
  sessionScope: SCOPE,
  channelIdentity: { channelKind: 'teams', channelUserId: 'teams-user-1' },
  origin: {
    channelType: 'teams',
    scope: { kind: 'personal', userId: 'teams-user-1' },
    messageId: 'msg-2',
    replyToMessageId: 'reminder-1',
    channelConversationId: 'a:conv-1',
  },
} as unknown as Parameters<typeof uploadTurnFactsOf>[0];

/** The facts of `input` in a turn the kernel attested for CHANNEL_INPUT's room and user. */
const attested = <T>(fn: () => T): T => runWithChannelAttestation(attestationOf(CHANNEL_INPUT), fn);
const factsOf = (input: Parameters<typeof uploadTurnFactsOf>[0], unattended = false) =>
  attested(() => uploadTurnFactsOf(input, unattended));

function memoryBindings(): {
  store: AttachmentBindingStore;
  rows: Map<string, { binding: AttachmentScopeBinding; upload?: AttachmentUploadFacts }>;
} {
  const rows = new Map<string, { binding: AttachmentScopeBinding; upload?: AttachmentUploadFacts }>();
  return {
    rows,
    store: {
      get: (key) => Promise.resolve(rows.get(key)?.binding),
      bindIfAbsent: (key, binding, upload) => {
        if (!rows.has(key)) rows.set(key, { binding, ...(upload ? { upload } : {}) });
        return Promise.resolve();
      },
    },
  };
}

const inScope = <T>(scope: string, fn: () => Promise<T>): Promise<T> =>
  turnContext.run({ turnId: 't1', turnDate: '2026-12-08', sessionScope: scope }, fn);

const grants = { isToolGranted: () => true, holdsPlugin: () => true };

/** Inside a kernel agent turn whose recorded conversation is `scope`, with that scope. */
const inKernelRoom = <T>(scope: string, fn: () => Promise<T>): Promise<T> =>
  openAgentTurn(grants, {
    agentSlug: 'a',
    uploadTurn: { sessionScope: scope, senderPrincipal: 'user:x', turnKey: 'k' },
  }).run(() => inScope(scope, fn));

function spyReader(): { reader: AttachmentReader; reads: string[] } {
  const reads: string[] = [];
  return {
    reads,
    reader: {
      readByStorageKey: (key) => {
        reads.push(key);
        return Promise.resolve({ bytes: Buffer.from('x') });
      },
      readByUrl: (url) => {
        reads.push(url);
        return Promise.resolve({ bytes: Buffer.from('x') });
      },
    },
  };
}

describe('ADR-0415 · upload facts of a turn', () => {
  it('records conversation, sender (channel identity), message, reply and conversation id', () => {
    const facts = factsOf(CHANNEL_INPUT);
    assert.ok(facts);
    assert.equal(facts.sessionScope, SCOPE);
    assert.equal(facts.senderPrincipal, 'user:teams-user-1');
    assert.equal(facts.messageId, 'msg-2');
    assert.equal(facts.replyToMessageId, 'reminder-1');
    assert.equal(facts.channelConversationId, 'a:conv-1');
    assert.match(facts.turnKey, /^[0-9a-f-]{36}$/);
  });

  it('records nothing for an unattended turn, a turn without channel identity or origin, or an unaddressable room', () => {
    assert.equal(factsOf(CHANNEL_INPUT, true), undefined);
    assert.equal(factsOf({ ...CHANNEL_INPUT, unattended: true }), undefined);
    assert.equal(factsOf({ ...CHANNEL_INPUT, channelIdentity: undefined }), undefined);
    assert.equal(factsOf({ ...CHANNEL_INPUT, origin: undefined }), undefined);
    assert.equal(factsOf({ ...CHANNEL_INPUT, sessionScope: 'http-default' }), undefined);
  });

  it('records nothing without the kernel attestation, or for another room or user than attested', () => {
    assert.equal(uploadTurnFactsOf(CHANNEL_INPUT, false), undefined, 'no attestation (a plugin-stated turn)');
    assert.equal(runWithChannelAttestation(null, () => uploadTurnFactsOf(CHANNEL_INPUT, false)), undefined);
    const otherUser = { ...CHANNEL_INPUT, channelIdentity: { channelKind: 'teams', channelUserId: 'teams-user-2' } };
    assert.equal(attested(() => uploadTurnFactsOf(otherUser as typeof CHANNEL_INPUT, false)), undefined);
    assert.equal(attested(() => uploadTurnFactsOf({ ...CHANNEL_INPUT, sessionScope: 'personal:teams-user-2' }, false)), undefined);
  });

  it('records nothing in a consultation', () => {
    const scope = {
      agentSlug: 'b',
      fromAgentSlug: 'a',
      fromTurnId: 't',
      callId: 'c',
      allowedPluginIds: new Set<string>(),
      memoryAccess: 'none' as const,
      readers: { kind: 'unknown' } as never,
      result: {},
    };
    assert.equal(attested(() => runAsConsultation(scope, () => uploadTurnFactsOf(CHANNEL_INPUT, false))), undefined);
  });

  it('keeps the facts on the frozen kernel record', () => {
    const identity = freezeAgentTurnIdentity({ agentSlug: 'a', uploadTurn: factsOf(CHANNEL_INPUT) });
    assert.ok(Object.isFrozen(identity.uploadTurn));
    assert.equal(identity.uploadTurn?.senderPrincipal, 'user:teams-user-1');
  });
});

describe('ADR-0415 · binding of a stated upload', () => {
  const stated = { fileName: '../../etc/Beleg\u202E.pdf', contentType: 'Application/PDF; charset=binary', sizeBytes: 42 };

  it('records the upload facts inside a person turn of the same room', async () => {
    const { store, rows } = memoryBindings();
    const reader = audienceGuardedAttachmentReader(spyReader().reader, store);
    const facts = factsOf(CHANNEL_INPUT);
    await openAgentTurn(grants, { agentSlug: 'belegbert', ...(facts ? { uploadTurn: facts } : {}) }).run(() =>
      inScope(SCOPE, async () => reader.bindToCurrentConversation?.('k1', stated)),
    );
    const upload = rows.get('k1')?.upload;
    assert.ok(upload);
    assert.equal(upload.senderPrincipal, 'user:teams-user-1');
    assert.equal(upload.turnKey, facts?.turnKey);
    assert.equal(upload.fileName, 'Beleg.pdf', 'no path, no bidi override');
    assert.equal(upload.mediaType, 'application/pdf');
    assert.equal(upload.sizeBytes, 42);
    assert.equal(upload.channelConversationId, 'a:conv-1');
  });

  it('binds the room alone outside a person turn or for another room', async () => {
    const { store, rows } = memoryBindings();
    const reader = audienceGuardedAttachmentReader(spyReader().reader, store);
    await inScope(SCOPE, async () => reader.bindToCurrentConversation?.('k-no-turn', stated));
    const facts = factsOf(CHANNEL_INPUT);
    await openAgentTurn(grants, { agentSlug: 'b', ...(facts ? { uploadTurn: facts } : {}) }).run(() =>
      inScope('personal:someone-else', async () => reader.bindToCurrentConversation?.('k-other-room', stated)),
    );
    assert.ok(rows.get('k-no-turn'));
    assert.equal(rows.get('k-no-turn')?.upload, undefined);
    assert.equal(rows.get('k-other-room')?.upload, undefined);
  });

  it('a released binding is unreadable for read_attachment and the key check', async () => {
    const spy = spyReader();
    const store: AttachmentBindingStore = {
      get: () => Promise.resolve({ scopeKind: 'personal', scopeRef: SCOPE, released: true }),
      bindIfAbsent: () => Promise.resolve(),
    };
    const reader = audienceGuardedAttachmentReader(spy.reader, store);
    assert.equal(await inScope(SCOPE, () => reader.readByStorageKey('k1')), undefined);
    assert.deepEqual(spy.reads, []);
    assert.equal(await inKernelRoom(SCOPE, () => createAttachmentKeyCheck(store).isReadableHere('k1')), false);
  });

  it('cleans file names and media types', () => {
    assert.equal(cleanUploadFileName('C:\\Users\\x\\Quittung 03.12.jpg'), 'Quittung 03.12.jpg');
    assert.equal(cleanUploadFileName('\u0000\u0007'), 'upload');
    assert.equal(cleanUploadFileName('..'), 'upload');
    assert.equal(Array.from(cleanUploadFileName('a'.repeat(300))).length, 120);
    assert.equal(normaliseMediaType('IMAGE/JPEG'), 'image/jpeg');
    assert.equal(normaliseMediaType('not a type'), 'application/octet-stream');
  });
});

describe('ADR-0178 · key check and URL reads', () => {
  it('the key check answers like read_attachment: bound here or not at all', async () => {
    const { store } = memoryBindings();
    await store.bindIfAbsent('mine', { scopeKind: 'personal', scopeRef: SCOPE });
    await store.bindIfAbsent('theirs', { scopeKind: 'personal', scopeRef: 'personal:other' });
    const check = createAttachmentKeyCheck(store);
    assert.equal(await inKernelRoom(SCOPE, () => check.isReadableHere('mine')), true);
    assert.equal(await inKernelRoom(SCOPE, () => check.isReadableHere('theirs')), false);
    assert.equal(await inKernelRoom(SCOPE, () => check.isReadableHere('never-bound')), false);
    assert.equal(await createAttachmentKeyCheck(undefined).isReadableHere('mine'), false);
  });

  it('the key check refuses outside a kernel turn and under a scope a plugin made for another room', async () => {
    const { store } = memoryBindings();
    await store.bindIfAbsent('theirs', { scopeKind: 'personal', scopeRef: 'personal:other' });
    const check = createAttachmentKeyCheck(store);
    assert.equal(await inScope('personal:other', () => check.isReadableHere('theirs')), false, 'no kernel turn');
    // The kernel's turn is SCOPE's; a plugin runs code under a scope naming the other room.
    assert.equal(await inKernelRoom(SCOPE, () => inScope('personal:other', () => check.isReadableHere('theirs'))), false);
  });

  it('readByUrl refuses links into the own object store and non-http URLs', async () => {
    const spy = spyReader();
    const reader = audienceGuardedAttachmentReader(spy.reader, memoryBindings().store, {
      isOwnStoreUrl: ownStoreUrlMatcher('https://fly.storage.tigris.dev'),
    });
    assert.equal(await reader.readByUrl('https://fly.storage.tigris.dev/bucket/teams-attachments/x.pdf?X-Amz-Signature=1'), undefined);
    assert.equal(await reader.readByUrl('https://bucket.fly.storage.tigris.dev/teams-attachments/x.pdf'), undefined);
    assert.equal(await reader.readByUrl('file:///etc/passwd'), undefined);
    assert.ok(await reader.readByUrl('https://smba.trafficmanager.net/files/abc'));
    assert.deepEqual(spy.reads, ['https://smba.trafficmanager.net/files/abc']);
  });

  it('readByUrl checks every redirect hop: no own store, no internal host (S3)', async () => {
    const own = ownStoreUrlMatcher('https://fly.storage.tigris.dev');
    const reader = createAttachmentReader(undefined, {
      refusesRedirectTo: (url) => own(url) || urlNamesInternalHost(url),
    });
    const routes: Record<string, Response> = {};
    const redirect = (to: string): Response => new Response(null, { status: 302, headers: { location: to } });
    const realFetch = globalThis.fetch;
    const fetched: string[] = [];
    globalThis.fetch = ((input: string | URL, init?: RequestInit) => {
      assert.equal(init?.redirect, 'manual');
      const url = String(input);
      fetched.push(url);
      return Promise.resolve(routes[url] ?? new Response('bytes', { status: 200 }));
    }) as typeof fetch;
    try {
      routes['https://files.example/a'] = redirect('https://bucket.fly.storage.tigris.dev/teams-attachments/x.pdf');
      assert.equal(await reader.readByUrl('https://files.example/a'), undefined);
      routes['https://files.example/b'] = redirect('http://169.254.169.254/latest/meta-data');
      assert.equal(await reader.readByUrl('https://files.example/b'), undefined);
      routes['https://files.example/c'] = redirect('/next');
      const followed = await reader.readByUrl('https://files.example/c');
      assert.equal(Buffer.from(followed?.bytes ?? []).toString(), 'bytes');
      routes['https://loop.example/x'] = redirect('https://loop.example/x');
      fetched.length = 0;
      assert.equal(await reader.readByUrl('https://loop.example/x'), undefined);
      assert.equal(fetched.length, ATTACHMENT_URL_MAX_REDIRECTS + 1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('the matcher matches nothing without an endpoint', () => {
    assert.equal(ownStoreUrlMatcher(undefined)('https://anything.example/x'), false);
    assert.equal(ownStoreUrlMatcher('not a url')('https://anything.example/x'), false);
    assert.equal(ownStoreUrlMatcher('http://seaweedfs:8333')('http://seaweedfs:8333/b/k'), true);
    assert.equal(ownStoreUrlMatcher('https://store.example')('https://evilstore.example/k'), false);
  });
});

describe('ADR-0415 · manifest declaration and update reason', () => {
  it('parses media types and the size bound, capped at 25 MiB', () => {
    assert.deepEqual(
      parseTurnUploadsDeclaration({ media_types: ['application/pdf', 'image/JPG', 'image/jpeg'], max_bytes: 10 * 1024 * 1024 }, 'p'),
      { media_types: ['application/pdf', 'image/jpeg'], max_bytes: 10 * 1024 * 1024 },
    );
    assert.equal(parseTurnUploadsDeclaration({ media_types: ['application/pdf'], max_bytes: 10 ** 12 }, 'p')?.max_bytes, 25 * 1024 * 1024);
  });

  it('drops a malformed declaration (the plugin then reads nothing)', () => {
    assert.equal(parseTurnUploadsDeclaration(undefined, 'p'), null);
    // ADR-0433 — the requirement is kept, a malformed one drops the declaration.
    assert.equal(
      parseTurnUploadsDeclaration({ media_types: ['application/pdf'], max_bytes: 10, requires_upload_ingest_off: true }, 'p')
        ?.requires_upload_ingest_off,
      true,
    );
    assert.equal(
      parseTurnUploadsDeclaration({ media_types: ['application/pdf'], max_bytes: 10, requires_upload_ingest_off: false }, 'p')
        ?.requires_upload_ingest_off,
      undefined,
    );
    assert.equal(parseTurnUploadsDeclaration({ media_types: ['application/pdf'], max_bytes: 10, requires_upload_ingest_off: 'yes' }, 'p'), null);
    const off = { media_types: ['application/pdf'], max_bytes: 10, requires_upload_ingest_off: true as const };
    assert.equal(addsTurnUploads(off, { media_types: ['application/pdf'], max_bytes: 10 }), true, 'dropping the requirement widens');
    assert.equal(addsTurnUploads({ media_types: ['application/pdf'], max_bytes: 10 }, off), false, 'adding it narrows');
    assert.equal(parseTurnUploadsDeclaration({ media_types: ['image/*'], max_bytes: 1 }, 'p'), null);
    assert.equal(parseTurnUploadsDeclaration({ media_types: [], max_bytes: 1 }, 'p'), null);
    assert.equal(parseTurnUploadsDeclaration({ media_types: ['application/pdf'], max_bytes: 0 }, 'p'), null);
    assert.equal(parseTurnUploadsDeclaration(['application/pdf'], 'p'), null);
  });

  it('asks for confirmation when an update newly declares or widens it', () => {
    const pdf = { media_types: ['application/pdf'], max_bytes: 1000 };
    assert.equal(addsTurnUploads(null, pdf), true);
    assert.equal(addsTurnUploads(pdf, pdf), false);
    assert.equal(addsTurnUploads(pdf, { media_types: ['application/pdf', 'image/jpeg'], max_bytes: 1000 }), true);
    assert.equal(addsTurnUploads(pdf, { media_types: ['application/pdf'], max_bytes: 2000 }), true);
    assert.equal(addsTurnUploads(pdf, { media_types: ['application/pdf'], max_bytes: 10 }), false);
    assert.equal(addsTurnUploads(pdf, null), false);
    const plugin = (turnUploads: typeof pdf | null): Pick<Plugin, 'kind' | 'permissions_summary'> =>
      ({ kind: 'integration', permissions_summary: { turn_uploads: turnUploads } }) as unknown as Pick<Plugin, 'kind' | 'permissions_summary'>;
    assert.deepEqual(updateConfirmationReasons(plugin(null), plugin(pdf)), ['adds_turn_uploads']);
    assert.deepEqual(updateConfirmationReasons(plugin(pdf), plugin(pdf)), []);
  });
});

describe('ADR-0415 · signatures', () => {
  it('knows PDF, JPEG, PNG, GIF and HEIC by their leading bytes', () => {
    assert.equal(detectMediaType(Buffer.from('%PDF-1.4')), 'application/pdf');
    assert.equal(detectMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
    assert.equal(detectMediaType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), 'image/png');
    assert.equal(detectMediaType(Buffer.from('GIF89a')), 'image/gif');
    assert.equal(detectMediaType(Buffer.from([0, 0, 0, 24, ...Buffer.from('ftypheic')])), 'image/heic');
    assert.equal(detectMediaType(Buffer.from('hello')), undefined);
    // iPhone: generic HEIF major brand, HEIC as compatible brand; AVIF stays unknown.
    const ftyp = (major: string, ...compatible: string[]): Buffer => {
      const body = Buffer.from(`ftyp${major}\0\0\0\0${compatible.join('')}`, 'latin1');
      const size = Buffer.alloc(4);
      size.writeUInt32BE(body.length + 4);
      return Buffer.concat([size, body]);
    };
    assert.equal(detectMediaType(ftyp('mif1', 'mif1', 'heic')), 'image/heic');
    assert.equal(detectMediaType(ftyp('mif1', 'mif1', 'avif')), undefined);
    assert.equal(detectMediaType(ftyp('mif1', 'mif1', 'heic', 'avif')), undefined);
    assert.equal(detectMediaType(ftyp('mif1', 'mif1')), undefined);
    assert.equal(canonicalMediaType('image/jpg'), 'image/jpeg');
  });
});

describe('ADR-0415 · settings and retention sweep', () => {
  const settings = (values: Record<string, unknown>) => ({
    get: <T,>(key: string) => Promise.resolve((values[key] ?? null) as T | null),
  });

  it('reads the window and the retention, and treats invalid values as unset', async () => {
    const log: string[] = [];
    assert.deepEqual(await readTurnUploadSettings(undefined, (m) => log.push(m)), { windowMinutes: 0, chatRetentionDays: null });
    assert.deepEqual(
      await readTurnUploadSettings(settings({ turn_upload_window_minutes: 30, chat_upload_retention_days: 30 }), (m) => log.push(m)),
      { windowMinutes: 30, chatRetentionDays: 30 },
    );
    assert.deepEqual(
      await readTurnUploadSettings(settings({ turn_upload_window_minutes: 5000, chat_upload_retention_days: 0 }), (m) => log.push(m)),
      { windowMinutes: 0, chatRetentionDays: null },
    );
    assert.equal(log.length, 2);
  });

  it('releases expired uploads, deletes their objects and audits the plugin-read ones', async () => {
    const expired: ExpiredUploadRow[] = [
      { storageKey: 'k-read', uploadId: 'u1', scopeKind: 'personal', scopeRef: SCOPE, senderPrincipal: 'user:a', pluginRead: true },
      { storageKey: 'k-old', uploadId: null, scopeKind: 'personal', scopeRef: SCOPE, senderPrincipal: null, pluginRead: false },
    ];
    const audits: TurnUploadAuditRow[] = [];
    const deleted: string[] = [];
    let cutoffs: [Date, Date | null] | undefined;
    const store = {
      expired: (read: Date, bound: Date | null) => {
        cutoffs = [read, bound];
        return Promise.resolve(expired.splice(0));
      },
      releaseByKey: () => Promise.resolve(true),
      markObjectDeleted: () => Promise.resolve(),
      releasedWithObject: () => Promise.resolve(['k-failed-earlier']),
      audit: (row: TurnUploadAuditRow) => {
        audits.push(row);
        return Promise.resolve();
      },
    } as unknown as TurnUploadStore;
    const released = await sweepTurnUploads({
      store: () => store,
      objects: () => ({ delete: (key: string) => (deleted.push(key), Promise.resolve()) }),
      settings: () => Promise.resolve({ windowMinutes: 0, chatRetentionDays: 30 }),
      log: () => undefined,
      now: () => new Date('2026-12-31T00:00:00Z'),
    });
    assert.equal(released, 2);
    assert.deepEqual(deleted, ['k-read', 'k-old', 'k-failed-earlier'], 'a failed earlier delete is retried (S1)');
    assert.equal(audits.length, 1);
    assert.equal(audits[0]?.reason, 'retention');
    assert.equal(cutoffs?.[0].toISOString(), '2026-12-17T00:00:00.000Z');
    assert.equal(cutoffs?.[1]?.toISOString(), '2026-12-01T00:00:00.000Z');
  });
  it('caches the settings for a minute and does not cache a failure', async () => {
    let calls = 0;
    let fail = false;
    let at = 0;
    const read = cachedTurnUploadSettings(() => {
      calls++;
      return fail ? Promise.reject(new Error('db down')) : Promise.resolve({ windowMinutes: 0, chatRetentionDays: null });
    }, () => at);
    await read();
    await read();
    assert.equal(calls, 1);
    at = TURN_UPLOAD_SETTINGS_TTL_MS;
    fail = true;
    await assert.rejects(read());
    fail = false;
    await read();
    assert.equal(calls, 3, 'a failed read is asked again');
  });
});
