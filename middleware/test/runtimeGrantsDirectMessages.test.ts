/**
 * ADR-0420 — `direct_messages` is the fifth grant of the plugin consent
 * surface (`GET|PUT /api/v1/admin/runtime/installed/:id/grants`), and
 * `GET …/direct-sends` lists whom a plugin let an agent write to.
 *
 * What the operator relies on: nothing is granted at install; consent never
 * exceeds the declaration (channels), names only agents and people that
 * exist; the policy is validated (limits, window, `directory` needs a total);
 * `null` revokes; every change is audited, and a widening to the whole
 * directory is named on its own.
 */
import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';

import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';

import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import type { DirectMessageGrant, DirectMessageGrantStore } from '../src/channels/operatorDirectSend/grantStore.js';
import type { SendLogStore } from '../src/channels/operatorDirectSend/sendLog.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import type { PluginCatalog, PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { createRuntimeRouter } from '../src/routes/runtime.js';
import { signIn } from './_helpers/requestIdentity.js';

type FetchResponse = Awaited<ReturnType<typeof fetch>>;

const PLUGIN = '@test/pleo';
const OPERATOR = 'operator@example.com';
const ANNA = '11111111-1111-4111-8111-111111111111';
const NOBODY = '99999999-9999-4999-8999-999999999999';

interface Harness {
  readonly baseUrl: string;
  readonly grants: Map<string, DirectMessageGrant>;
  readonly auditRows: AuditEntryInput[];
  readonly logLines: string[];
  close(): Promise<void>;
}

function catalogWith(declared: { channels: string[]; reason: string } | null): PluginCatalog {
  const entry = {
    plugin: {
      id: PLUGIN,
      name: 'Pleo',
      version: '0.1.0',
      permissions_summary: { public_paths: [], kernel_capabilities: [], direct_messages: declared },
    },
    manifest: {},
    source_path: '<test>',
    source_kind: 'manifest-v1',
    origin: 'installed',
  } as unknown as PluginCatalogEntry;
  return {
    get: (id: string) => (id === PLUGIN ? entry : undefined),
    list: () => [entry],
  } as unknown as PluginCatalog;
}

function memoryGrantStore(grants: Map<string, DirectMessageGrant>): DirectMessageGrantStore {
  return {
    get: (pluginId) => Promise.resolve(grants.get(pluginId)),
    put: (pluginId, policy, grantedBy) => {
      grants.set(pluginId, { pluginId, policy, grantedBy, grantedAt: new Date('2026-12-08T10:00:00Z') });
      return Promise.resolve();
    },
    revoke: (pluginId) => Promise.resolve(grants.delete(pluginId)),
    narrowChannels: () => Promise.resolve([]),
  };
}

async function makeHarness(
  opts: {
    declared?: { channels: string[]; reason: string } | null;
    noStore?: boolean;
    sendLog?: SendLogStore;
    noAgentCheck?: boolean;
  } = {},
): Promise<Harness> {
  const registry = new InMemoryInstalledRegistry();
  await registry.register({
    id: PLUGIN,
    installed_version: '0.1.0',
    installed_at: new Date().toISOString(),
    status: 'active',
    config: {},
  });
  const grants = new Map<string, DirectMessageGrant>();
  const auditRows: AuditEntryInput[] = [];
  const logLines: string[] = [];
  const app: Express = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => {
    signIn(req, { email: OPERATOR });
    next();
  });
  const stub = { names: () => [], counts: () => ({}) };
  app.use(
    '/api/v1/admin/runtime',
    createRuntimeRouter({
      installedRegistry: registry,
      verifyConnection: async () => undefined,
      serviceRegistry: stub as never,
      turnHookRegistry: stub as never,
      backgroundJobRegistry: stub as never,
      chatAgentWrapRegistry: { labels: () => [], count: () => 0 } as never,
      promptContributionRegistry: { labels: () => [], count: () => 0 } as never,
      catalog: catalogWith(
        opts.declared === undefined ? { channels: ['teams'], reason: 'Belege nachfordern' } : opts.declared,
      ),
      ...(opts.noStore ? {} : { directMessageGrantStore: memoryGrantStore(grants) }),
      ...(opts.noAgentCheck ? {} : { agentExists: (slug: string) => slug === 'belegbert' }),
      knownPersonIds: (ids: readonly string[]) => Promise.resolve(new Set(ids.filter((id) => id === ANNA))),
      ...(opts.sendLog ? { operatorDirectSendLog: opts.sendLog } : {}),
      audit: {
        record: (entry: AuditEntryInput) => {
          auditRows.push(entry);
          return Promise.resolve();
        },
      },
      // `log` reaches the grants router through the runtime deps; RuntimeDeps
      // does not name it.
      ...({ log: (line: string) => logLines.push(line) } as Record<string, unknown>),
    }),
  );
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${String(port)}/api/v1/admin/runtime/installed/${encodeURIComponent(PLUGIN)}`,
    grants,
    auditRows,
    logLines,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function put(h: Harness, body: unknown): Promise<FetchResponse> {
  return fetch(`${h.baseUrl}/grants`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const LIST_POLICY = {
  channel_types: ['teams'],
  agents: ['belegbert'],
  recipients: { mode: 'list', person_ids: [ANNA] },
};

interface View {
  direct_messages: {
    declared: { channels: string[]; reason: string } | null;
    granted: {
      channel_types: string[];
      agents: string[];
      recipients: { mode: string; person_ids?: string[] };
      daily_limit_per_recipient: number;
      daily_limit_total: number | null;
      rate_per_minute: number;
      window: { timezone: string; weekdays: number[]; from: string; until: string };
    } | null;
    granted_by: string | null;
    unreadable: boolean;
  };
}

void describe('ADR-0420 — direct messages on the consent surface', () => {
  void it('shows the request and nothing granted at first', async () => {
    const h = await makeHarness();
    try {
      const view = (await (await fetch(`${h.baseUrl}/grants`)).json()) as View;
      assert.deepEqual(view.direct_messages.declared, { channels: ['teams'], reason: 'Belege nachfordern' });
      assert.equal(view.direct_messages.granted, null);
      assert.equal(view.direct_messages.unreadable, false);
    } finally {
      await h.close();
    }
  });

  void it('grants a policy with the defaults, from the session, and audits it', async () => {
    const h = await makeHarness();
    try {
      const res = await put(h, { direct_messages: LIST_POLICY });
      assert.equal(res.status, 200);
      const view = (await res.json()) as View;
      assert.deepEqual(view.direct_messages.granted, {
        channel_types: ['teams'],
        agents: ['belegbert'],
        recipients: { mode: 'list', person_ids: [ANNA] },
        daily_limit_per_recipient: 1,
        daily_limit_total: null,
        rate_per_minute: 30,
        window: { timezone: 'Europe/Berlin', weekdays: [1, 2, 3, 4, 5], from: '09:00', until: '17:00' },
      });
      assert.equal(view.direct_messages.granted_by, OPERATOR);
      assert.equal(h.auditRows.length, 1);
      assert.equal(h.auditRows[0]?.action, 'plugin.grants_change');
      assert.ok((h.auditRows[0]?.after as { direct_messages?: unknown }).direct_messages);
      assert.match(h.logLines.join('\n'), /granted direct messages/);
    } finally {
      await h.close();
    }
  });

  void it('names a widening to the whole directory in the audit, and null revokes', async () => {
    const h = await makeHarness();
    try {
      assert.equal((await put(h, { direct_messages: LIST_POLICY })).status, 200);
      const widened = await put(h, {
        direct_messages: { ...LIST_POLICY, recipients: { mode: 'directory' }, daily_limit_total: 200 },
      });
      assert.equal(widened.status, 200);
      assert.match(h.logLines.join('\n'), /widened direct-message recipients to the whole directory/);
      assert.equal((await put(h, { direct_messages: null })).status, 200);
      assert.equal(h.grants.size, 0);
      assert.match(h.logLines.join('\n'), /revoked direct messages/);
      assert.equal(h.auditRows.length, 3);
      assert.equal('direct_messages' in (h.auditRows[2]?.after as object), false);
    } finally {
      await h.close();
    }
  });

  void it('refuses consent beyond the declaration, unknown agents and unknown people', async () => {
    const h = await makeHarness();
    try {
      const cases: [unknown, string][] = [
        [{ ...LIST_POLICY, channel_types: ['slack'] }, 'runtime.direct_messages_channel_not_declared'],
        [{ ...LIST_POLICY, agents: ['someone-else'] }, 'runtime.direct_messages_unknown_agent'],
        [{ ...LIST_POLICY, recipients: { mode: 'list', person_ids: [NOBODY] } }, 'runtime.direct_messages_unknown_person'],
        [{ ...LIST_POLICY, recipients: { mode: 'directory' } }, 'runtime.invalid_direct_messages'],
        [{ ...LIST_POLICY, daily_limit_per_recipient: 6 }, 'runtime.invalid_direct_messages'],
        [{ ...LIST_POLICY, rate_per_minute: 0 }, 'runtime.invalid_direct_messages'],
        [{ ...LIST_POLICY, window: { timezone: 'Mars/Base', weekdays: [1], from: '09:00', until: '17:00' } }, 'runtime.invalid_direct_messages'],
        [{ ...LIST_POLICY, window: { timezone: 'Europe/Berlin', weekdays: [1], from: '17:00', until: '09:00' } }, 'runtime.invalid_direct_messages'],
        [{ ...LIST_POLICY, window: { timezone: 'Europe/Berlin', weekdays: [], from: '09:00', until: '17:00' } }, 'runtime.invalid_direct_messages'],
        [{ ...LIST_POLICY, recipients: { mode: 'list', person_ids: ['anna@example.test'] } }, 'runtime.invalid_direct_messages'],
        ['all', 'runtime.invalid_direct_messages'],
      ];
      for (const [body, code] of cases) {
        const res = await put(h, { direct_messages: body });
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.equal(((await res.json()) as { code: string }).code, code, JSON.stringify(body));
      }
      assert.equal(h.grants.size, 0);
      assert.equal(h.auditRows.length, 0);
    } finally {
      await h.close();
    }
    // #2590 — without a way to check agents, every agent is unknown.
    const blind = await makeHarness({ noAgentCheck: true });
    try {
      const res = await put(blind, { direct_messages: LIST_POLICY });
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.direct_messages_unknown_agent');
      assert.equal(blind.grants.size, 0);
    } finally {
      await blind.close();
    }
  });

  void it('refuses a grant to a plugin that does not ask, and answers 503 without a database', async () => {
    const undeclared = await makeHarness({ declared: null });
    try {
      const res = await put(undeclared, { direct_messages: LIST_POLICY });
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.direct_messages_not_declared');
    } finally {
      await undeclared.close();
    }
    const noDb = await makeHarness({ noStore: true });
    try {
      const res = await put(noDb, { direct_messages: LIST_POLICY });
      assert.equal(res.status, 503);
    } finally {
      await noDb.close();
    }
  });

  void it('lists the send log, validates paging, and answers 503 without it', async () => {
    const calls: unknown[] = [];
    const sendLog = {
      list: (pluginId: string, query: unknown) => {
        calls.push([pluginId, query]);
        return Promise.resolve([{ id: 'r1', agentSlug: 'belegbert', outcome: 'delivered', dryRun: false }]);
      },
    } as unknown as SendLogStore;
    const h = await makeHarness({ sendLog });
    try {
      const res = await fetch(`${h.baseUrl}/direct-sends?limit=10&before=2026-12-08T10:00:00Z`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { sends: unknown[]; retention_days: number };
      assert.equal(body.sends.length, 1);
      assert.equal(body.retention_days, 90);
      assert.deepEqual(calls, [[PLUGIN, { limit: 10, before: new Date('2026-12-08T10:00:00Z') }]]);
      assert.equal((await fetch(`${h.baseUrl}/direct-sends?limit=0`)).status, 400);
      assert.equal((await fetch(`${h.baseUrl}/direct-sends?before=yesterday`)).status, 400);
    } finally {
      await h.close();
    }
    const none = await makeHarness();
    try {
      assert.equal((await fetch(`${none.baseUrl}/direct-sends`)).status, 503);
    } finally {
      await none.close();
    }
  });
});

void describe('ADR-0420 — a stored policy the kernel cannot read grants nothing', () => {
  void it('shows it as unreadable', async () => {
    const h = await makeHarness();
    try {
      h.grants.set(PLUGIN, {
        pluginId: PLUGIN,
        policy: undefined,
        grantedBy: 'x',
        grantedAt: new Date(),
      });
      const view = (await (await fetch(`${h.baseUrl}/grants`)).json()) as View;
      assert.equal(view.direct_messages.granted, null);
      assert.equal(view.direct_messages.unreadable, true);
    } finally {
      await h.close();
    }
  });
});
