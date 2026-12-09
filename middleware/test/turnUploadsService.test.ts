/**
 * ADR-0415 — `turnUploads@1` without a database: the order of the answers
 * (`not_declared`, then `not_found` from the kernel's turn record, then size
 * and type), the bytes, the audit before the hand-over, release, and the
 * reach taken from `currentAgentTurn()` (never the plugin-visible scope).
 * The reach SQL itself is pinned in `turnUploadStore.pg.test.ts`.
 */
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { describe, it } from 'node:test';

import {
  withUploadNamesMasked,
  type AgentTurnGrants,
  type AgentTurnIdentity,
} from '@idaria/orchestrator';

import type { TurnUploadsDeclaration } from '../src/turnUploads/declaration.js';
import { createTurnUploadsService, type TurnUploadsDeps } from '../src/turnUploads/service.js';
import type { ReachQuery, ReadableUploadRow, TurnUploadAuditRow, TurnUploadStore } from '../src/turnUploads/store.js';
import { currentUploadTurnReach } from '../src/turnUploads/wiring.js';
import { actingAgent, openAgentTurn, runTurnWithUploadIngest } from './_helpers/kernelBootHandles.js';

const PLUGIN = '@acme/integration-expenses';
const OTHER_PLUGIN = '@acme/integration-other';
const UPLOAD_ID = '6b0f6a0e-1d4c-4a6e-9f39-1a2b3c4d5e6f';
const PDF = Buffer.from('%PDF-1.7\n% receipt\n');
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const DECLARED: TurnUploadsDeclaration = { media_types: ['application/pdf', 'image/jpeg'], max_bytes: 1024 };

const grantsHolding = (...plugins: string[]): AgentTurnGrants => ({
  isToolGranted: () => true,
  holdsPlugin: (pluginId) => plugins.includes(pluginId),
});

const IDENTITY: AgentTurnIdentity = {
  agentSlug: 'belegbert',
  uploadTurn: {
    sessionScope: 'personal:teams-user-1',
    senderPrincipal: 'user:teams-user-1',
    turnKey: 'turn-key-1',
    messageId: 'msg-2',
    channelConversationId: 'a:conv-1',
  },
};

function row(overrides: Partial<ReadableUploadRow> = {}): ReadableUploadRow {
  return {
    uploadId: UPLOAD_ID,
    storageKey: 'teams-attachments/t/conv/receipt.pdf',
    fileName: 'receipt.pdf',
    mediaType: 'application/pdf',
    sizeBytes: PDF.length,
    boundAt: new Date('2026-12-08T09:00:00Z'),
    inCurrentTurn: true,
    replyToMessageId: 'reminder-1',
    firstPluginReadAt: null,
    ...overrides,
  };
}

interface Harness {
  readonly deps: TurnUploadsDeps;
  readonly queries: ReachQuery[];
  readonly audits: TurnUploadAuditRow[];
  readonly firstReads: string[];
  readonly released: string[];
  readonly deleted: string[];
  readonly markedDeleted: string[];
}

function harness(options: {
  readonly rows?: ReadableUploadRow[];
  readonly bytes?: Buffer;
  readonly declaration?: TurnUploadsDeclaration | null;
  readonly auditFails?: boolean;
  readonly noStore?: boolean;
  readonly deleteFails?: boolean;
  readonly deletedAgent?: boolean;
  readonly turnIngest?: 'on' | 'off';
} = {}): Harness {
  const rows = options.rows ?? [row()];
  const queries: ReachQuery[] = [];
  const audits: TurnUploadAuditRow[] = [];
  const firstReads: string[] = [];
  const released: string[] = [];
  const deleted: string[] = [];
  const markedDeleted: string[] = [];
  const store: TurnUploadStore = {
    listReadable: (query) => {
      queries.push(query);
      return Promise.resolve(rows);
    },
    findReadable: (query, uploadId) => {
      queries.push(query);
      return Promise.resolve(rows.find((r) => r.uploadId === uploadId));
    },
    markFirstRead: (uploadId) => {
      firstReads.push(uploadId);
      return Promise.resolve();
    },
    release: (uploadId) => {
      released.push(uploadId);
      return Promise.resolve(rows.find((r) => r.uploadId === uploadId)?.storageKey);
    },
    releaseByKey: () => Promise.resolve(true),
    expired: () => Promise.resolve([]),
    markObjectDeleted: (key) => {
      markedDeleted.push(key);
      return Promise.resolve();
    },
    releasedWithObject: () => Promise.resolve([]),
    audit: (entry) => {
      if (options.auditFails) return Promise.reject(new Error('audit down'));
      audits.push(entry);
      return Promise.resolve();
    },
    storageKeysOfSenders: () => Promise.resolve([]),
    deleteForSenders: () => Promise.resolve(0),
    countForSenders: () => Promise.resolve(0),
  };
  const deps: TurnUploadsDeps = {
    store: () => (options.noStore ? undefined : store),
    objects: () => ({
      getStream: () =>
        Promise.resolve({ stream: Readable.from([options.bytes ?? PDF]), contentType: undefined, contentLength: undefined }),
      delete: (key: string) => {
        if (options.deleteFails) return Promise.reject(new Error('store down'));
        deleted.push(key);
        return Promise.resolve();
      },
    }),
    declarationOf: (pluginId) => (pluginId === PLUGIN ? (options.declaration === undefined ? DECLARED : options.declaration) : null),
    reachFor: currentUploadTurnReach,
    agentIdOf: (slug) => (options.deletedAgent === true ? undefined : `id-of-${slug}`),
    turnUploadIngest: () => options.turnIngest,
    settings: () => Promise.resolve({ windowMinutes: 0, chatRetentionDays: null }),
    now: () => new Date('2026-12-08T10:00:00Z'),
    log: () => undefined,
  };
  return { deps, queries, audits, firstReads, released, deleted, markedDeleted };
}

/** Runs `fn` inside an open agent turn of the kernel. */
function inTurn<T>(fn: () => T, grants = grantsHolding(PLUGIN), identity: AgentTurnIdentity = IDENTITY): T {
  return openAgentTurn(grants, identity).run(fn);
}

describe('ADR-0415 · turnUploads@1 reach', () => {
  it('answers nothing outside an agent turn', async () => {
    const h = harness();
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await service.list(), []);
    assert.deepEqual(await service.read(UPLOAD_ID), { ok: false, reason: 'not_found' });
    assert.deepEqual(await service.release(UPLOAD_ID, 'delivered'), { ok: false, reason: 'not_found' });
    assert.equal(h.queries.length, 0, 'the store is not asked');
  });

  it('answers not_declared before anything else, also inside a turn', async () => {
    const h = harness({ declaration: null });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'not_declared' });
    assert.deepEqual(await inTurn(() => service.list()), []);
    assert.deepEqual(await createTurnUploadsService(h.deps, OTHER_PLUGIN).read(UPLOAD_ID), {
      ok: false,
      reason: 'not_declared',
    });
  });

  it('reads nothing when the turn has no upload facts (consultation, trigger, web chat)', async () => {
    const h = harness();
    const service = createTurnUploadsService(h.deps, PLUGIN);
    const result = await inTurn(() => service.read(UPLOAD_ID), grantsHolding(PLUGIN), { agentSlug: 'belegbert' });
    assert.deepEqual(result, { ok: false, reason: 'not_found' });
  });

  it('reads nothing when the turn agent does not hold the plugin', async () => {
    const h = harness();
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID), grantsHolding(OTHER_PLUGIN)), {
      ok: false,
      reason: 'not_found',
    });
  });

  it('reads nothing after the turn ended (a timer a tool left behind)', async () => {
    const h = harness();
    const service = createTurnUploadsService(h.deps, PLUGIN);
    const turn = openAgentTurn(grantsHolding(PLUGIN), IDENTITY);
    const later = turn.run(() => () => service.read(UPLOAD_ID));
    turn.end();
    assert.deepEqual(await turn.run(later), { ok: false, reason: 'not_found' });
  });

  it('reads nothing where kernel code acts for another agent inside the turn', async () => {
    const h = harness();
    const service = createTurnUploadsService(h.deps, PLUGIN);
    const other = grantsHolding(PLUGIN);
    const result = await inTurn(() => actingAgent.run(other, () => service.read(UPLOAD_ID), { agentSlug: 'other' }));
    assert.deepEqual(result, { ok: false, reason: 'not_found' });
  });

  it('asks the store with the kernel record of the turn', async () => {
    const h = harness();
    const service = createTurnUploadsService(h.deps, PLUGIN);
    await inTurn(() => service.list());
    const query = h.queries[0];
    assert.ok(query);
    assert.equal(query.pluginId, PLUGIN);
    assert.equal(query.agentSlug, 'belegbert');
    assert.equal(query.agentId, 'id-of-belegbert', 'the live agent id from the registry');
    assert.equal(query.scopeKind, 'personal');
    assert.equal(query.senderPrincipal, 'user:teams-user-1');
    assert.equal(query.turnKey, 'turn-key-1');
    assert.equal(query.messageId, 'msg-2');
    assert.equal(query.channelConversationId, 'a:conv-1');
    assert.equal(query.windowStart, null, 'no window by default');
    assert.equal(query.boundRetentionCutoff, null, 'no general retention by default');
    assert.equal(query.readRetentionCutoff.toISOString(), '2026-11-24T10:00:00.000Z', '14 days before now');
  });

  it('lists only uploads of a declared type within the size limit (nit)', async () => {
    const h = harness({
      rows: [
        row(),
        row({ uploadId: 'b1f0f6a0-0000-4a6e-9f39-1a2b3c4d5e6f', mediaType: 'image/png' }),
        row({ uploadId: 'c1f0f6a0-0000-4a6e-9f39-1a2b3c4d5e6f', sizeBytes: 4096 }),
      ],
    });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    const listed = await inTurn(() => service.list());
    assert.deepEqual(listed.map((u) => u.uploadId), [UPLOAD_ID]);
  });

  it('reads nothing for an agent the registry no longer serves (deleted)', async () => {
    const h = harness({ deletedAgent: true });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'not_found' });
    assert.deepEqual(await inTurn(() => service.list()), []);
    assert.deepEqual(h.queries, [], 'the store is not asked');
  });

  it('answers unavailable without a store (no Postgres)', async () => {
    const h = harness({ noStore: true });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'unavailable' });
  });
});

describe('ADR-0415 · turnUploads@1 read', () => {
  it('hands over the bytes with their SHA-256, after the first-read mark and the audit', async () => {
    const h = harness();
    const service = createTurnUploadsService(h.deps, PLUGIN);
    const listed = await inTurn(() => service.list());
    assert.deepEqual(listed, [
      {
        uploadId: UPLOAD_ID,
        fileName: 'receipt.pdf',
        mediaType: 'application/pdf',
        sizeBytes: PDF.length,
        uploadedAt: '2026-12-08T09:00:00.000Z',
        inCurrentTurn: true,
        replyToMessageId: 'reminder-1',
      },
    ]);
    const result = await inTurn(() => service.read(UPLOAD_ID));
    assert.ok(result.ok);
    assert.deepEqual(Buffer.from(result.bytes), PDF);
    assert.equal(result.sha256, createHash('sha256').update(PDF).digest('hex'));
    assert.equal(result.detectedMediaType, 'application/pdf');
    assert.deepEqual(h.firstReads, [UPLOAD_ID]);
    assert.equal(h.audits.length, 1);
    const audit = h.audits[0];
    assert.equal(audit?.action, 'read');
    assert.equal(audit?.fileExtension, 'pdf');
    assert.equal(audit?.sha256, result.sha256);
    assert.equal('fileName' in (audit ?? {}), false, 'no file name in the audit');
  });

  it('decides not_found before size and type: a foreign upload is never described', async () => {
    const h = harness({ rows: [] });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'not_found' });
  });

  it('refuses a stated size over the manifest bound', async () => {
    const h = harness({ rows: [row({ sizeBytes: 4096 })] });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'too_large' });
  });

  it('refuses bytes over the bound when the channel stated no size', async () => {
    const h = harness({ rows: [row({ sizeBytes: null })], bytes: Buffer.concat([PDF, Buffer.alloc(2048)]) });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'too_large' });
    assert.deepEqual(h.audits, [], 'nothing handed over, nothing audited');
  });

  it('refuses a stated type the manifest does not declare', async () => {
    const h = harness({ rows: [row({ mediaType: 'image/png' })], bytes: PNG });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'media_type_not_declared' });
  });

  it('refuses bytes of a known type other than the stated one', async () => {
    const h = harness({ rows: [row({ mediaType: 'image/jpeg' })], bytes: PNG });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'media_type_mismatch' });
  });

  it('refuses bytes without the signature of the stated known type (HTML stated as PDF)', async () => {
    const h = harness({ bytes: Buffer.from('<html><script>alert(1)</script></html>') });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'media_type_mismatch' });
    assert.deepEqual(h.audits, []);
  });

  it('withholds the bytes when the audit cannot be written', async () => {
    const h = harness({ auditFails: true });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'unavailable' });
  });
});

describe('ADR-0433 · requires_upload_ingest_off', () => {
  const REQUIRES_OFF: TurnUploadsDeclaration = { ...DECLARED, requires_upload_ingest_off: true };

  it('answers model_ingest_on while the turn recorded `on`, before not_found; list is empty', async () => {
    const h = harness({ declaration: REQUIRES_OFF, turnIngest: 'on' });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'model_ingest_on' });
    assert.deepEqual(await inTurn(() => service.read('not-a-handle')), { ok: false, reason: 'model_ingest_on' });
    assert.deepEqual(await inTurn(() => service.release(UPLOAD_ID, 'delivered')), { ok: false, reason: 'model_ingest_on' });
    assert.deepEqual(await inTurn(() => service.list()), []);
    assert.deepEqual(h.queries, [], 'the store is not asked');
    assert.deepEqual(h.released, []);
  });

  it('reads as usual in a turn that keeps uploads from the model', async () => {
    const h = harness({ declaration: REQUIRES_OFF, turnIngest: 'off' });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    const result = await inTurn(() => service.read(UPLOAD_ID));
    assert.equal(result.ok, true);
  });

  it('fail closed: a turn that recorded no decision does not read', async () => {
    const h = harness({ declaration: REQUIRES_OFF });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.read(UPLOAD_ID)), { ok: false, reason: 'model_ingest_on' });
  });

  it('without the property a plugin reads under either setting', async () => {
    const h = harness({ turnIngest: 'on' });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.equal((await inTurn(() => service.read(UPLOAD_ID))).ok, true);
  });
});

describe('ADR-0415 · turnUploads@1 release', () => {
  it('releases a readable upload, deletes the object and audits the reason', async () => {
    const h = harness();
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.release(UPLOAD_ID, 'delivered')), { ok: true });
    assert.deepEqual(h.released, [UPLOAD_ID]);
    assert.deepEqual(h.deleted, ['teams-attachments/t/conv/receipt.pdf']);
    assert.deepEqual(h.markedDeleted, ['teams-attachments/t/conv/receipt.pdf']);
    assert.equal(h.audits[0]?.action, 'release');
    assert.equal(h.audits[0]?.reason, 'delivered');
  });

  it('a failed object delete releases the binding but leaves it unmarked for the sweep (S1)', async () => {
    const h = harness({ deleteFails: true });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.release(UPLOAD_ID, 'delivered')), { ok: true });
    assert.deepEqual(h.released, [UPLOAD_ID]);
    assert.deepEqual(h.markedDeleted, []);
  });

  it('releases nothing of an undeclared type or past the size limit (S2)', async () => {
    for (const rows of [[row({ mediaType: 'image/png' })], [row({ sizeBytes: 4096 })]]) {
      const h = harness({ rows });
      const service = createTurnUploadsService(h.deps, PLUGIN);
      assert.deepEqual(await inTurn(() => service.release(UPLOAD_ID, 'discarded')), { ok: false, reason: 'not_found' });
      assert.deepEqual(h.released, []);
      assert.deepEqual(h.deleted, []);
    }
  });

  it('releases only what the same call could read, and only for the two reasons', async () => {
    const h = harness();
    const service = createTurnUploadsService(h.deps, PLUGIN);
    assert.deepEqual(await inTurn(() => service.release('6b0f6a0e-0000-4a6e-9f39-1a2b3c4d5e6f', 'delivered')), {
      ok: false,
      reason: 'not_found',
    });
    assert.deepEqual(
      await inTurn(() => service.release(UPLOAD_ID, 'retention' as unknown as 'delivered')),
      { ok: false, reason: 'not_found' },
    );
    assert.deepEqual(h.released, []);
  });
});

describe('ADR-0433 · the name net knows what turnUploads@1 handed out', () => {
  it('a file of an earlier message listed on an off turn is masked in that turn’s tool results', async () => {
    const h = harness({ rows: [row({ fileName: 'Apotheke_0112.pdf', inCurrentTurn: false })] });
    const service = createTurnUploadsService(h.deps, PLUGIN);
    const off = (): Promise<'off'> => Promise.resolve('off');
    const masked = await runTurnWithUploadIngest(off, { userMessage: 'reich ihn ein' }, () =>
      inTurn(async () => {
        await service.list();
        return withUploadNamesMasked('Beleg Apotheke_0112.pdf eingereicht');
      }),
    );
    assert.equal(masked, 'Beleg [file] eingereicht');
    // On an `on` turn the plugin's result stays as it is.
    const on = (): Promise<'on'> => Promise.resolve('on');
    const plain = await runTurnWithUploadIngest(on, { userMessage: 'x' }, () =>
      inTurn(async () => {
        await service.list();
        return withUploadNamesMasked('Beleg Apotheke_0112.pdf eingereicht');
      }),
    );
    assert.equal(plain, 'Beleg Apotheke_0112.pdf eingereicht');
  });
});
