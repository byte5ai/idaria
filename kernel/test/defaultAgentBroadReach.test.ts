/**
 * #2054 — spec 2042 §5.7: designating an agent with access to every
 * connected system as a default agent needs the administrator's explicit
 * confirmation and is audited (`agent.broad_reach_default`). An agent short
 * of everything is set without asking.
 */

import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';

import type { ConfigStore, AgentRuntimeRegistry } from '@idaria/orchestrator';

import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import type { InstalledRegistry } from '../src/plugins/installedRegistry.js';
import type { PluginCatalog } from '../src/plugins/manifestLoader.js';
import { createAdminDefaultAgentsRouter } from '../src/routes/managementLayer.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { signedInAs } from './_helpers/requestIdentity.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';

const ODOO = '@acme/integration-odoo';
const SEARCH = '@acme/web-search';

interface Harness {
  base: string;
  audits: AuditEntryInput[];
  upserts: Array<{ agentId: string | null }>;
  /** ADR 0482 — how often the registry reloaded. */
  reloads: number;
  close(): Promise<void>;
}

async function harness(
  grantsOfMira: string[],
  opts: { failAuditAction?: string } = {},
): Promise<Harness> {
  let reloads = 0;
  let deleted = false;
  const audits: AuditEntryInput[] = [];
  const upserts: Array<{ agentId: string | null }> = [];
  const mira = { id: 'a-mira', slug: 'mira', name: 'Mira', status: 'enabled', blueprint: 'standard' };
  const record = {
    id: mira.id,
    slug: mira.slug,
    name: mira.name,
    status: 'enabled',
    deleted: false,
    defaultable: true,
    availableToEveryone: true,
    availableChannels: null,
    bindable: true,
  };
  const store = {
    getAgentBySlug: (slug: string) => Promise.resolve(slug === 'mira' ? mira : undefined),
    listAgentPlugins: () => Promise.resolve(grantsOfMira.map((pluginId) => ({ agentId: mira.id, pluginId, config: {}, enabled: true }))),
    routing: {
      listDefaultEntries: () => Promise.resolve([]),
      upsertDefaultEntry: (input: { principal: string | null; channelType: string | null; agentId: string | null }) => {
        upserts.push({ agentId: input.agentId });
        return Promise.resolve({ id: 'e1', ...input, updatedAt: new Date(0), updatedBy: null });
      },
      deleteDefaultEntry: () => {
        deleted = true;
        return Promise.resolve(true);
      },
    },
  } as unknown as ConfigStore;
  const registry = {
    reload: () => {
      reloads += 1;
      return Promise.resolve();
    },
    get: () => undefined,
    list: () => [],
    routingView: () => ({
      agentBySlug: (slug: string) => (slug === 'mira' ? record : undefined),
      agentById: (id: string) => (id === mira.id ? record : undefined),
      agents: () => [record],
      defaultEntries: () => [],
      availabilityPrincipals: () => [],
      selections: () => [],
      groupMembership: () => [],
    }),
  } as unknown as AgentRuntimeRegistry;
  const entries = [
    { plugin: { id: ODOO, name: 'Odoo', kind: 'integration' }, manifest: {} },
    { plugin: { id: SEARCH, name: 'Web search', kind: 'tool' }, manifest: {} },
  ];
  const catalog = { get: (id: string) => entries.find((e) => e.plugin.id === id), list: () => entries } as unknown as PluginCatalog;
  const installed = { list: () => [ODOO, SEARCH].map((id) => ({ id, status: 'active' })) } as unknown as InstalledRegistry;
  const app = express();
  app.use(express.json());
  app.use(signedInAs());
  app.use(
    '/default-agents',
    createAdminDefaultAgentsRouter({
      getConfigStore: () => store,
      getRegistry: () => registry,
      audit: (entry) => {
        if (entry.action === opts.failAuditAction) return Promise.reject(new Error('admin_audit is unwritable'));
        audits.push(entry);
        return Promise.resolve();
      },
      reachSources: () => ({ catalog, installed }),
      // ADR 0482 — the step puts the fakes back when it throws.
      transaction: inMemoryTransaction(() => {
        const upserted = upserts.length;
        const audited = audits.length;
        const wasDeleted = deleted;
        return () => {
          upserts.length = upserted;
          audits.length = audited;
          deleted = wasDeleted;
        };
      }),
    }),
  );
  const server: Server = await listenLoopback(app);
  return {
    base: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/default-agents`,
    audits,
    upserts,
    get reloads() {
      return reloads;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function put(h: Harness, body: Record<string, unknown>) {
  const res = await fetch(h.base, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

// ADR-0366 — the broad-reach confirmation binds per-user and per-channel
// defaults; the instance entry holds the base modules only (below).
const CHANNEL = { principal: null, channel_type: 'teams', agent_slug: 'mira' };
const INSTANCE = { principal: null, channel_type: null, agent_slug: 'mira' };

describe('ADR 0482 — a default-agent entry commits with its audit rows', () => {
  it('a failing broad-reach row answers 500: no entry, no row, no reload', async () => {
    const h = await harness([ODOO, SEARCH], { failAuditAction: 'agent.broad_reach_default' });
    try {
      const res = await put(h, { ...CHANNEL, confirmBroadReach: true });
      assert.equal(res.status, 500, JSON.stringify(res.json));
      assert.deepEqual(h.upserts, []);
      assert.deepEqual(h.audits, []);
      assert.equal(h.reloads, 0);
    } finally {
      await h.close();
    }
  });

  it('a failing delete row answers 500 and reloads nothing', async () => {
    const h = await harness([], { failAuditAction: 'agent.default_entry.delete' });
    try {
      const res = await fetch(`${h.base}/0b6c1f8e-3f5a-4c1d-9a8e-2f4b6d8c0a11`, { method: 'DELETE' });
      assert.equal(res.status, 500);
      assert.equal(h.reloads, 0);
    } finally {
      await h.close();
    }
  });
});

describe('#2054 — a default agent with every connected system is confirmed and audited', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  it('409 without confirmation; confirmed: set and audited as agent.broad_reach_default', async () => {
    h = await harness([ODOO, SEARCH]);
    const refused = await put(h, CHANNEL);
    assert.equal(refused.status, 409, JSON.stringify(refused.json));
    assert.equal(refused.json['error'], 'broad_reach_confirmation_required');
    assert.equal(refused.json['change'], 'default_agent');
    assert.deepEqual(h.upserts, [], 'nothing written');

    const ok = await put(h, { ...CHANNEL, confirmBroadReach: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.deepEqual(h.upserts, [{ agentId: 'a-mira' }]);
    assert.deepEqual(
      h.audits.map((a) => a.action),
      ['agent.default_entry.set', 'agent.broad_reach_default'],
    );
  });

  it('#2513 — the refusal names the entry, and its token binds it (ADR-0410)', async () => {
    h = await harness([ODOO, SEARCH]);
    const teams = await put(h, CHANNEL);
    assert.equal(teams.status, 409);
    assert.deepEqual(teams.json['target'], { principal: null, channel_type: 'teams' });
    const changes = teams.json['changes'] as Array<Record<string, unknown>>;
    assert.deepEqual(changes[0]?.['target'], { principal: null, channel_type: 'teams' });
    assert.match(String(teams.json['message']), /in channel "teams"/);
    const token = String(teams.json['confirmToken']);
    assert.match(token, /^brc3:[0-9a-f]{64}$/);

    // The confirmation shown for the Teams entry, sent with another entry of the same agent.
    const OTHER = { principal: 'user:anna@example.com', channel_type: 'teams', agent_slug: 'mira' };
    const moved = await put(h, { ...OTHER, confirmBroadReach: true, confirmToken: token });
    assert.equal(moved.status, 409, JSON.stringify(moved.json));
    assert.equal(moved.json['staleConfirmation'], true);
    assert.deepEqual(moved.json['target'], { principal: 'user:anna@example.com', channel_type: 'teams' });
    assert.notEqual(moved.json['confirmToken'], token);
    assert.deepEqual(h.upserts, [], 'nothing written');

    const ok = await put(h, { ...CHANNEL, confirmBroadReach: true, confirmToken: token });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    const audit = h.audits.find((a) => a.action === 'agent.broad_reach_default');
    assert.deepEqual((audit?.after as Record<string, unknown> | undefined)?.['target'], {
      principal: null,
      channel_type: 'teams',
    });
  });

  it('#2513 — a token of the previous format (`brc2:`) is answered with a fresh refusal', async () => {
    h = await harness([ODOO, SEARCH]);
    const stale = await put(h, { ...CHANNEL, confirmBroadReach: true, confirmToken: 'brc2:' + '0'.repeat(64) });
    assert.equal(stale.status, 409);
    assert.equal(stale.json['staleConfirmation'], true);
    assert.deepEqual(h.upserts, []);
  });

  it('an agent short of everything, or `off`, is set without asking', async () => {
    h = await harness([ODOO]);
    assert.equal((await put(h, CHANNEL)).status, 200);
    assert.equal((await put(h, { ...CHANNEL, agent_slug: null })).status, 200);
    assert.equal(h.audits.some((a) => a.action === 'agent.broad_reach_default'), false);
  });
});

describe('ADR-0366 — the instance default agent holds the base modules only', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });

  it('an agent with any grant cannot become the instance default, confirmed or not', async () => {
    h = await harness([ODOO]);
    const refused = await put(h, { ...INSTANCE, confirmBroadReach: true });
    assert.equal(refused.status, 409, JSON.stringify(refused.json));
    assert.equal(refused.json['error'], 'default_agent_base_only');
    assert.deepEqual(refused.json['grants'], [`plugin:${ODOO}`]);
    assert.deepEqual(h.upserts, [], 'nothing written');
  });

  it('an agent without grants, or `off`, becomes the instance default', async () => {
    h = await harness([]);
    assert.equal((await put(h, INSTANCE)).status, 200);
    assert.equal((await put(h, { ...INSTANCE, agent_slug: null })).status, 200);
    assert.deepEqual(h.upserts, [{ agentId: 'a-mira' }, { agentId: null }]);
  });
});
