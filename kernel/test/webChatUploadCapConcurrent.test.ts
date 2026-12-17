/**
 * ADR-0333 — the web-chat upload caps hold for uploads that run at the same
 * time. The composer starts one request per selected file at once; each must
 * count the uploads the others admitted, so an account never ends up above
 * `WEB_CHAT_UPLOADS_PER_ACCOUNT` and a chat never above
 * `WEB_CHAT_UPLOADS_PER_CHAT`. Refused uploads keep no file and no row.
 */
import { strict as assert } from 'node:assert';
import { after, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';
import { InMemoryMemoryStore } from '@idaria/memory';
import { ChatSessionStore } from '@idaria/orchestrator';

import { InMemoryAttachmentBindingStore } from '../src/audience/postgresAttachmentBindingStore.js';
import {
  createChatUploadsRouter,
  lockAccountUploads,
  type ChatUploadDeps,
  WEB_CHAT_UPLOAD_PRODUCER,
  WEB_CHAT_UPLOADS_PER_CHAT,
} from '../src/routes/chatUploads.js';
import type { Queryable } from '../src/platform/transaction.js';
import {
  createGeneratedObjectsRegistry,
  InMemoryGeneratedObjectStore,
} from '../src/services/generatedObjects.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { signIn } from './_helpers/requestIdentity.js';

const ANNA = { sub: 'anna@example.test', idaria_user_id: 'u-anna' };
const PER_ACCOUNT = 3;
const CHAT = 'chatcapanna';
const OTHER_CHAT = 'chatcapanna2';

/** A slow object store: requests overlap while their bytes are in transfer. */
class SlowObjects {
  readonly objects = new Map<string, Buffer>();
  failPut = false;
  async put(key: string, body: Buffer): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (this.failPut) throw new Error('store down');
    this.objects.set(key, body);
  }
  delete(key: string): Promise<void> {
    this.objects.delete(key);
    return Promise.resolve();
  }
}

describe('ADR-0333 — upload caps under concurrent uploads', () => {
  let server: Server;
  let base: string;
  let objects: SlowObjects;
  let bindings: InMemoryAttachmentBindingStore;
  let ledger: InMemoryGeneratedObjectStore;
  let registry: ReturnType<typeof createGeneratedObjectsRegistry>;
  let chats: ChatSessionStore;
  let nextId = 0;

  const deps: ChatUploadDeps = {
    store: () => objects,
    bindings: { get: (k) => bindings.get(k), bindIfAbsent: (k, b) => bindings.bindIfAbsent(k, b) },
    transaction: inMemoryTransaction(),
    recordUpload: (key, owner) => registry.recordFor(WEB_CHAT_UPLOAD_PRODUCER, key, owner),
    uploadsOf: async (owner) =>
      (await registry.rows({ scope: owner.scope, ownerIdariaUserId: owner.ownerIdariaUserId })).map((r) => r.storageKey),
    accountUploadCount: async (ownerIdariaUserId) => (await registry.rows({ ownerIdariaUserId })).length,
    uploadsPerAccount: PER_ACCOUNT,
    releaseUpload: async (key, owner) => {
      await registry.release(
        { scope: owner.scope, ownerIdariaUserId: owner.ownerIdariaUserId },
        (row) => row.producer === WEB_CHAT_UPLOAD_PRODUCER && row.storageKey === key,
      );
    },
    getChatSessionStore: () => chats,
    newUploadId: () => `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`,
  };

  before(async () => {
    const app = express();
    app.use((req, _res, next) => {
      signIn(req, ANNA);
      next();
    });
    app.use('/api', createChatUploadsRouter(deps));
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api`;
  });


  after(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(async () => {
    objects = new SlowObjects();
    bindings = new InMemoryAttachmentBindingStore();
    ledger = new InMemoryGeneratedObjectStore();
    registry = createGeneratedObjectsRegistry({ store: () => ledger, currentTurn: () => undefined });
    registry.registerDeleter(WEB_CHAT_UPLOAD_PRODUCER, (key) => objects.delete(key));
    chats = new ChatSessionStore(new InMemoryMemoryStore());
    for (const id of [CHAT, OTHER_CHAT]) {
      await chats.save({ id, title: 'c', createdAt: 1, updatedAt: 1, messages: [], ownerUserId: ANNA.sub });
    }
    nextId = 0;
    deps.uploadsPerAccount = PER_ACCOUNT;
  });

  function upload(fileName: string, sessionId = CHAT): Promise<Response> {
    const form = new FormData();
    form.set('sessionId', sessionId);
    form.set('file', new Blob([new Uint8Array(Buffer.from('%PDF-'))]), fileName);
    return fetch(`${base}/chat/uploads`, { method: 'POST', body: form });
  }

  it('admits only up to the account cap when five files arrive at once', async () => {
    const responses = await Promise.all(
      [0, 1, 2, 3, 4].map((i) => upload(`f${String(i)}.pdf`, i % 2 === 0 ? CHAT : OTHER_CHAT)),
    );
    const codes = await Promise.all(
      responses.map(async (res) => (res.status === 201 ? 'ok' : ((await res.json()) as { code: string }).code)),
    );
    assert.equal(codes.filter((c) => c === 'ok').length, PER_ACCOUNT);
    assert.deepEqual(
      codes.filter((c) => c !== 'ok'),
      ['chat_upload.account_limit', 'chat_upload.account_limit'],
    );
    assert.equal((await ledger.select({ ownerIdariaUserId: 'u-anna' })).length, PER_ACCOUNT);
    // A refused upload keeps neither its file nor a binding.
    assert.equal(objects.objects.size, PER_ACCOUNT);
    for (const key of objects.objects.keys()) assert.ok(await bindings.get(key));
  });

  it('admits only up to the chat cap when files arrive at once', async () => {
    deps.uploadsPerAccount = WEB_CHAT_UPLOADS_PER_CHAT + 10;
    for (let i = 0; i < WEB_CHAT_UPLOADS_PER_CHAT - 2; i += 1) {
      await registry.recordFor(WEB_CHAT_UPLOAD_PRODUCER, `web-chat/${CHAT}/x${String(i)}/a.pdf`, {
        ownerIdariaUserId: 'u-anna',
        scope: CHAT,
      });
    }
    const responses = await Promise.all([0, 1, 2, 3].map((i) => upload(`f${String(i)}.pdf`)));
    const codes = await Promise.all(
      responses.map(async (res) => (res.status === 201 ? 'ok' : ((await res.json()) as { code: string }).code)),
    );
    assert.equal(codes.filter((c) => c === 'ok').length, 2);
    assert.deepEqual(
      codes.filter((c) => c !== 'ok'),
      ['chat_upload.chat_limit', 'chat_upload.chat_limit'],
    );
    assert.equal((await ledger.select({ scope: CHAT })).length, WEB_CHAT_UPLOADS_PER_CHAT);
    assert.equal(objects.objects.size, 2);
  });

  it('a failed store write frees the cap slot it took', async () => {
    objects.failPut = true;
    const res = await upload('f.pdf');
    assert.equal(res.status, 500);
    assert.equal((await ledger.select({ ownerIdariaUserId: 'u-anna' })).length, 0);
    objects.failPut = false;
    const again = await Promise.all([0, 1, 2].map((i) => upload(`g${String(i)}.pdf`)));
    assert.deepEqual(
      again.map((r) => r.status),
      [201, 201, 201],
    );
  });

  it('takes the account lock as a transaction-scoped advisory lock', async () => {
    const calls: Array<{ text: string; values: unknown[] | undefined }> = [];
    const db = {
      query: (text: string, values?: unknown[]) => {
        calls.push({ text, values });
        return Promise.resolve({ rows: [] });
      },
    } as unknown as Queryable;
    await lockAccountUploads(db, 'u-anna');
    assert.equal(calls.length, 1);
    assert.match(calls[0]!.text, /pg_advisory_xact_lock\(hashtext\(\$1\), hashtext\(\$2\)\)/);
    assert.deepEqual(calls[0]!.values, [WEB_CHAT_UPLOAD_PRODUCER, 'u-anna']);
  });
});
