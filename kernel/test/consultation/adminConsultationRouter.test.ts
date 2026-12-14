/**
 * #2049 × spec 2042 §5.4 — the draft agent of a Plugin Builder preview is
 * never configured through the consultation API: neither its switches nor a
 * grant from or to it. Reading stays allowed.
 */

import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

import express from 'express';

import { createAdminConsultationRouter } from '../../src/routes/adminConsultation.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';
import { inMemoryTransaction } from '../_helpers/inMemoryTransaction.js';
import { signedInAs } from '../_helpers/requestIdentity.js';

const writes: string[] = [];

function agent(slug: string) {
  return { id: `id-${slug}`, slug, blueprint: null } as never;
}

describe('admin consultation router — preview draft agents', () => {
  let server: Server;
  let base: string;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use(
      '/admin',
      createAdminConsultationRouter({
        getConfigStore: () => ({
          getAgentBySlug: async (slug: string) => agent(slug),
          getAgentById: async (id: string) => agent(id.replace(/^id-/, '')),
        }) as never,
        consultationStore: {
          getSwitches: async () => undefined,
          setSwitches: async (_id: string, body: object) => {
            writes.push('switches');
            return { consultable: false, mayConsult: false, ...body };
          },
          listGrantsOf: async () => [],
          upsertGrant: async () => {
            writes.push('grant');
            throw new Error('not reached');
          },
          deleteGrant: async () => false,
        } as never,
        discretionStore: {} as never,
        refreshBroker: async () => {},
      }),
    );
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/admin`;
  });

  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  async function put(path: string, body: object): Promise<{ status: number; error?: string }> {
    const res = await fetch(`${base}${path}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json()) as { error?: string };
    return { status: res.status, error: json.error };
  }

  it('refuses switching consultation on for a preview draft agent', async () => {
    const res = await put('/agents/builder-preview-abc/consultation', { consultable: true });
    assert.deepEqual(res, { status: 409, error: 'preview_draft_agent' });
  });

  it('refuses a grant from or to a preview draft agent', async () => {
    assert.equal((await put('/agents/builder-preview-abc/consultation/grants/sales', {})).status, 409);
    const to = await put('/agents/sales/consultation/grants/builder-preview-abc', {});
    assert.deepEqual(to, { status: 409, error: 'preview_draft_agent' });
    assert.deepEqual(writes, []);
  });

  it('still reads a preview draft agent and configures ordinary agents', async () => {
    const read = await fetch(`${base}/agents/builder-preview-abc/consultation`);
    assert.equal(read.status, 200);
    const ok = await put('/agents/sales/consultation', { mayConsult: true });
    assert.equal(ok.status, 200);
    assert.deepEqual(writes, ['switches']);
  });
});

describe('admin consultation router — one step per change (ADR 0482)', () => {
  let server: Server;
  let base: string;
  let switches = { consultable: false, mayConsult: false };
  let grant: { fromAgentId: string; toAgentId: string } | undefined;
  let readers: string[] = [];
  /** What the store's in-memory readership snapshot holds. */
  let snapshot: string[] = [];
  let auditFails = false;
  let refreshFails = false;
  let brokerRefreshes = 0;

  before(async () => {
    const app = express();
    app.use(signedInAs());
    app.use(express.json());
    const grantRow = (from: string, to: string) => ({
      fromAgentId: from,
      toAgentId: to,
      channelScope: null,
      allowedCapabilities: [],
      memoryAccess: 'none',
      disclosure: {},
      maxCallsPerTurn: 2,
      maxCallsPerDay: 50,
      createdBy: 'op',
      createdAt: new Date(0),
      updatedBy: null,
      updatedAt: new Date(0),
    });
    app.use(
      '/admin',
      createAdminConsultationRouter({
        getConfigStore: () => ({
          getAgentBySlug: async (slug: string) => agent(slug),
          getAgentById: async (id: string) => agent(id.replace(/^id-/, '')),
        }) as never,
        consultationStore: {
          getSwitches: async () => switches,
          setSwitches: async (_id: string, body: object) => {
            switches = { ...switches, ...body };
            return switches;
          },
          listGrantsOf: async () => [],
          upsertGrant: async (from: string, to: string) => {
            const before = grant ? grantRow(grant.fromAgentId, grant.toAgentId) : undefined;
            grant = { fromAgentId: from, toAgentId: to };
            return { before, after: grantRow(from, to) };
          },
          deleteGrant: async (from: string, to: string) => {
            const had = grant;
            grant = undefined;
            return had ? grantRow(from, to) : undefined;
          },
        } as never,
        discretionStore: {
          listReaderships: async () => [],
          readershipForChange: async () => undefined,
          upsertReadership: async (integration: string) => {
            readers = [...readers, integration];
            return { integration, declaration: { sensitivity: 'internal' } };
          },
          deleteReadership: async () => true,
          refreshReaderships: async () => {
            if (refreshFails) return false;
            snapshot = [...readers];
            return true;
          },
        } as never,
        refreshBroker: async () => {
          brokerRefreshes += 1;
        },
        recordAudit: async (_entry, tx) => {
          assert.ok(tx, 'the audit row is written inside the step');
          if (auditFails) throw new Error('audit insert failed');
        },
        transaction: inMemoryTransaction(() => {
          const s = { ...switches };
          const g = grant;
          const r = [...readers];
          return () => {
            switches = s;
            grant = g;
            readers = r;
          };
        }),
      }),
    );
    server = await listenLoopback(app);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/admin`;
  });

  after(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const send = (method: string, path: string, body: object = {}) =>
    fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('switches: an audit row that cannot be written → 500, the switches stay, no broker refresh', async () => {
    auditFails = true;
    brokerRefreshes = 0;
    const res = await send('PUT', '/agents/sales/consultation', { mayConsult: true });
    assert.equal(res.status, 500);
    assert.deepEqual(switches, { consultable: false, mayConsult: false });
    assert.equal(brokerRefreshes, 0);
    auditFails = false;
    assert.equal((await send('PUT', '/agents/sales/consultation', { mayConsult: true })).status, 200);
    assert.equal(switches.mayConsult, true);
    assert.equal(brokerRefreshes, 1);
  });

  it('grant: an audit row that cannot be written → 500, no grant', async () => {
    auditFails = true;
    grant = undefined;
    const res = await send('PUT', '/agents/sales/consultation/grants/hr', {});
    assert.equal(res.status, 500);
    assert.equal(grant, undefined);
    auditFails = false;
  });

  it('readership: an audit row that cannot be written → 500, nothing stored', async () => {
    auditFails = true;
    const res = await send('PUT', '/discretion/readerships/odoo', { readers: { kind: 'everyone' } });
    assert.equal(res.status, 500);
    assert.deepEqual(readers, []);
    assert.deepEqual(snapshot, [], 'a rolled-back step refreshes nothing');
    auditFails = false;
  });

  it('readership: the snapshot holds the change when the answer arrives', async () => {
    const res = await send('PUT', '/discretion/readerships/odoo', { readers: { kind: 'everyone' } });
    assert.equal(res.status, 200);
    assert.deepEqual(snapshot, ['odoo']);
  });

  it('readership: a refresh that could not read does not turn the committed change into an error', async () => {
    refreshFails = true;
    const res = await send('PUT', '/discretion/readerships/jira', { readers: { kind: 'everyone' } });
    refreshFails = false;
    assert.equal(res.status, 200);
    assert.ok(readers.includes('jira'), 'the change is committed');
  });
});
