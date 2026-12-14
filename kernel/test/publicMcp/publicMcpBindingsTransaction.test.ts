import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { describe, it } from 'node:test';

import express from 'express';

import type { AuditEntryInput } from '../../src/auth/adminAuditLog.js';
import {
  createInMemoryPublicMcpKeyBindingAdminStore,
  type PublicMcpKeyBindingAdminRow,
  type PublicMcpKeyBindingAdminStore,
} from '../../src/mcp/publicMcpKeyBindingsAdmin.js';
import { createPublicMcpBindingsRouter } from '../../src/routes/publicMcpBindingsRouter.js';
import { inMemoryTransaction } from '../_helpers/inMemoryTransaction.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';

/**
 * ADR 0482 — a binding save, revoke or restore commits the row and its
 * `mcp_server.public_binding_change` audit row together. The fake store is
 * the in-memory writer behind a holder the rollback can swap back.
 */

const INPUT = {
  keyId: 'key-1',
  agentId: 'sales',
  readTools: ['query_crm'],
  writeTools: ['create_lead'],
  writeRateLimitPerMinute: 5,
};

/** The in-memory writer, with a synchronous mirror of its rows so a rollback can put them back. */
function restorableStore(): { store: PublicMcpKeyBindingAdminStore; capture: () => () => void; locks: string[] } {
  let rows = new Map<string, PublicMcpKeyBindingAdminRow>();
  let inner = createInMemoryPublicMcpKeyBindingAdminStore();
  const locks: string[] = [];
  const mirror = (row: PublicMcpKeyBindingAdminRow | undefined): void => {
    if (row) rows.set(row.keyId, row);
  };
  const store: PublicMcpKeyBindingAdminStore = {
    list: () => inner.list(),
    get: (keyId) => inner.get!(keyId),
    async lock(keyId) {
      locks.push(keyId);
    },
    async upsert(input) {
      const result = await inner.upsert(input);
      mirror(result.binding);
      return result;
    },
    async setEnabled(keyId, enabled) {
      const row = await inner.setEnabled(keyId, enabled);
      mirror(row);
      return row;
    },
    remove: (keyId) => inner.remove(keyId),
  };
  const capture = () => {
    const saved = new Map(rows);
    return () => {
      rows = saved;
      inner = createInMemoryPublicMcpKeyBindingAdminStore([...saved.values()]);
    };
  };
  return { store, capture, locks };
}

async function mount(
  store: PublicMcpKeyBindingAdminStore,
  capture: () => () => void,
  audit: { fail: boolean; rows: AuditEntryInput[] },
): Promise<{ server: Server; url: string }> {
  const app = express();
  app.use(express.json());
  app.use(
    '/public-mcp-bindings',
    createPublicMcpBindingsRouter({
      getStore: () => store,
      adminSession: { hasValidSession: async () => true },
      audit: {
        record: async (entry) => {
          if (audit.fail) throw new Error('audit down');
          audit.rows.push(entry);
        },
      },
      transaction: inMemoryTransaction(capture),
    }),
  );
  const server = await listenLoopback(app);
  return { server, url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/public-mcp-bindings` };
}

const post = (url: string, body: unknown) =>
  fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('ADR 0482 · public MCP key bindings in one step', () => {
  it('a failed audit write answers 500 and leaves no binding behind; a retry starts fresh', async () => {
    const { store, capture, locks } = restorableStore();
    const audit = { fail: true, rows: [] as AuditEntryInput[] };
    const { server, url } = await mount(store, capture, audit);
    try {
      assert.equal((await post(url, INPUT)).status, 500);
      assert.deepEqual(await store.list(), []);
      audit.fail = false;
      assert.equal((await post(url, INPUT)).status, 201, 'the retry is a create, not a 409');
      assert.deepEqual(locks, ['key-1', 'key-1'], 'each save takes the key lock inside its step');
      assert.equal(audit.rows.length, 1);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  it('a failed audit write on revoke answers 500 and keeps the binding enabled', async () => {
    const { store, capture } = restorableStore();
    await store.upsert(INPUT);
    const audit = { fail: true, rows: [] as AuditEntryInput[] };
    const { server, url } = await mount(store, capture, audit);
    try {
      assert.equal((await fetch(`${url}/key-1/revoke`, { method: 'POST' })).status, 500);
      assert.equal((await store.get!('key-1'))?.enabled, true);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
