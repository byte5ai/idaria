/**
 * ADR 0481 (AUT-59) — the stores behind the agent administration routes join
 * a step when they are handed its transaction, on a real Postgres: a store
 * that opens its own transaction runs inside the step instead, a unique
 * conflict on a channel binding leaves the step usable, and a rolled-back step
 * leaves none of their rows behind. Through the triggers router, a failed
 * audit row rolls back the trigger change and its own trigger audit row.
 */

import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import express from 'express';
import { Pool } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';
import { signedInAs } from './_helpers/requestIdentity.js';

import { ConfigStore, ConfigValidationError } from '../packages/harness-agent-runtime/src/registry/configStore.js';
import { applyCoreMigrations } from '../packages/harness-agent-runtime/src/registry/migrator.js';
import { AgentTeamStore } from '../src/agentTeams/agentTeamStore.js';
import { PostgresDirectMessageGrantStore } from '../src/channels/adminDirectSend/grantStore.js';
import { DiscretionStore } from '../src/discretion/discretionStore.js';
import { ExecutionScopeStore } from '../src/execution/scopeStore.js';
import { createAdminConsultationRouter } from '../src/routes/adminConsultation.js';
import { transactionRunner, withTransaction } from '../src/platform/transaction.js';
import { createAdminTriggersRouter } from '../src/routes/adminTriggers.js';
import { RecipientProfileStore } from '../src/triggers/proactiveGate.js';
import { RecipientGrantStore } from '../src/triggers/recipientGrants.js';
import { DEFAULT_TRIGGER_LIMITS } from '../src/triggers/triggerPolicy.js';
import { TriggerService } from '../src/triggers/triggerService.js';
import { TriggerStore } from '../src/triggers/triggerStore.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'agentAdminTransaction',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const SCHEMA = `agent_admin_tx_${String(process.pid)}`;

/** A step that writes through the stores and then fails, as a failed audit insert does. */
const rolledBack = async (pool: Pool, work: Parameters<typeof withTransaction>[1]): Promise<void> => {
  await assert.rejects(
    withTransaction(pool, async (tx) => {
      await work(tx);
      throw new Error('audit insert failed');
    }),
    /audit insert failed/,
  );
};

describe('agent administration stores in one step (pg, ADR 0481)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let config: ConfigStore;
  let lead = '';
  let member = '';

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 4, options: `-c search_path=${SCHEMA},public` });
    await applyCoreMigrations(pool, () => undefined, MIGRATIONS_DIR);
    config = new ConfigStore(pool);
    lead = (await config.createAgent({ slug: 'lead', name: 'Lead' })).id;
    member = (await config.createAgent({ slug: 'member', name: 'Member' })).id;
  });

  after(async () => {
    await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => undefined);
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM channel_bindings');
    await pool.query('DELETE FROM agent_team_members');
    await pool.query('DELETE FROM agent_availability_principals');
    await pool.query(`UPDATE agents SET config_revisions = '{}'::jsonb, available_to_everyone = false`);
  });

  it('a revision claim, a column and the availability rows roll back with the step', async () => {
    await rolledBack(pool, async (tx) => {
      await config.claimConfigRevision(lead, 'availability', undefined, tx);
      await config.updateAgent(lead, { fastLane: false }, tx);
      await config.routing.setAvailability(lead, { everyone: true, channels: null, principals: ['user:a@example.com'] }, tx);
    });
    assert.equal((await config.configRevisions(lead)).availability, 0);
    assert.equal((await config.getAgentById(lead))?.availableToEveryone, false);
    assert.deepEqual(await config.routing.listAvailabilityPrincipals(), []);
  });

  it('a channel binding owned by another agent is refused without aborting the step', async () => {
    await config.createChannelBinding(member, { channelType: 'slack', channelKey: 'C1' });
    await withTransaction(pool, async (tx) => {
      await assert.rejects(
        config.createChannelBinding(lead, { channelType: 'slack', channelKey: 'C1' }, tx),
        ConfigValidationError,
      );
      // The step is still usable: the route looks the owner up on it.
      assert.equal((await config.resolveBinding('slack', 'C1', tx))?.agentId, member);
      await config.createChannelBinding(lead, { channelType: 'slack', channelKey: 'C2' }, tx);
    });
    assert.equal((await config.resolveBinding('slack', 'C2'))?.agentId, lead);
  });

  it('a team member added in a step joins it: no edge and no revision after a rollback', async () => {
    const teams = new AgentTeamStore(pool);
    await rolledBack(pool, async (tx) => {
      const added = await teams.addMember(lead, member, 'op', { claimTeamRevision: { expected: 0 } }, tx);
      assert.equal(added.created, true);
    });
    assert.deepEqual(await teams.listEdges(), []);
    assert.equal((await config.configRevisions(lead)).team, 0);
    // Without a step it keeps its own transaction.
    const added = await teams.addMember(lead, member, 'op', { claimTeamRevision: { expected: 0 } });
    assert.equal(added.revision, 1);
  });

  it('a deleted agent leaves the direct-message grants only when its step commits', async () => {
    const grants = new PostgresDirectMessageGrantStore(pool);
    await pool.query(
      `INSERT INTO plugin_direct_message_grants (plugin_id, channel_types, policy, granted_by)
       VALUES ('plugin-a', ARRAY['slack'], '{"agentSlugs":["lead"]}'::jsonb, 'op')`,
    );
    await rolledBack(pool, async (tx) => {
      assert.deepEqual(await grants.removeAgent('lead', tx), ['plugin-a']);
    });
    const { rows } = await pool.query<{ policy: { agentSlugs: string[] } }>(
      "SELECT policy FROM plugin_direct_message_grants WHERE plugin_id = 'plugin-a'",
    );
    assert.deepEqual(rows[0]?.policy.agentSlugs, ['lead']);
  });

  it('a kill switch already set is answered inside a step without aborting it; a rollback sets none', async () => {
    const store = new ExecutionScopeStore(pool);
    await pool.query('DELETE FROM execution_kill_switches');
    const first = await store.setKillSwitch({ level: 'agent', agentId: lead, reason: 'incident', setBy: 'op' });
    await withTransaction(pool, async (tx) => {
      const again = await store.setKillSwitch({ level: 'agent', agentId: lead, reason: 'again', setBy: 'op' }, tx);
      assert.equal(again.id, first.id);
      // The step is still usable after the conflict.
      assert.ok(await store.clearKillSwitch(first.id, 'op', tx));
    });
    await rolledBack(pool, async (tx) => {
      await store.setKillSwitch({ level: 'instance', reason: 'incident', setBy: 'op' }, tx);
    });
    assert.deepEqual(await store.listKillSwitches(), []);
  });

  it('a readership written in a step is in the snapshot when the answer arrives', async () => {
    const discretion = new DiscretionStore(pool);
    await discretion.declarationOf('odoo'); // loads the snapshot
    const app = express();
    app.use(signedInAs());
    app.use(express.json());
    app.use(
      createAdminConsultationRouter({
        getConfigStore: () => config,
        consultationStore: {} as never,
        discretionStore: discretion,
        refreshBroker: async () => undefined,
        recordAudit: async (_entry, tx) => {
          assert.ok(tx, 'the audit row is written inside the step');
        },
        transaction: transactionRunner(pool),
      }),
    );
    const server = app.listen(0);
    try {
      const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/discretion/readerships/odoo`;
      const put = await fetch(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sensitivity: 'restricted', readers: { kind: 'set', ids: ['anna'] } }),
      });
      assert.equal(put.status, 200);
      assert.equal((await discretion.declarationOf('odoo'))?.sensitivity, 'restricted');
      assert.equal((await fetch(url, { method: 'DELETE' })).status, 200);
      assert.equal(await discretion.declarationOf('odoo'), undefined);
    } finally {
      server.close();
    }
  });

  describe('triggers router', () => {
    let base = '';
    let server: ReturnType<ReturnType<typeof express>['listen']> | undefined;
    let auditFails = false;
    let triggerId = '';
    let store: TriggerStore;

    before(async () => {
      store = new TriggerStore(pool);
      const service = new TriggerService({
        store,
        limits: DEFAULT_TRIGGER_LIMITS,
        eventSources: () => [],
        checkDataAction: () => undefined,
        targetAllowed: () => false,
      });
      const at = (ms: number): string => new Date(Date.now() + ms).toISOString();
      const created = await service.create(
        'wake_at',
        { purpose: 'Erinnerung', time: at(3_600_000), until: at(7_200_000), actions: [{ type: 'post', template: 'Hallo' }] },
        {
          originator: null,
          agentId: lead,
          agentSlug: 'lead',
          origin: 'agent',
          ownerKey: null,
          contextKind: 'chat',
          contextId: 'teams:19:lead',
          liveContext: false,
          deliveryChannel: 'teams',
          deliveryRef: { chatId: '19:lead' },
          discretion: null,
          createdBy: 'agent:lead',
        },
      );
      assert.ok(created.ok, JSON.stringify(created));
      triggerId = created.trigger.id;
      const app = express();
      app.use(signedInAs());
      app.use(express.json());
      app.use(
        '/triggers',
        createAdminTriggersRouter({
          triggers: () =>
            ({ service, store, profiles: new RecipientProfileStore(pool), grants: new RecipientGrantStore(pool) }) as never,
          audit: async (_entry, tx) => {
            assert.ok(tx, 'the admin audit row is written inside the step');
            if (auditFails) throw new Error('audit insert failed');
          },
          transaction: transactionRunner(pool),
        }),
      );
      server = app.listen(0);
      base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/triggers`;
    });

    after(() => {
      server?.close();
    });

    const auditEvents = async (): Promise<string[]> =>
      (await pool.query<{ event: string }>('SELECT event FROM agent_trigger_audit WHERE trigger_id = $1 ORDER BY id', [triggerId])).rows.map(
        (r) => r.event,
      );

    it('pause: a failed admin audit row rolls back the pause and its trigger audit row', async () => {
      const before = await auditEvents();
      auditFails = true;
      const res = await fetch(`${base}/${triggerId}/pause`, { method: 'POST' });
      auditFails = false;
      assert.equal(res.status, 500);
      assert.equal((await store.get(triggerId))?.state, 'active');
      assert.deepEqual(await auditEvents(), before);
      assert.equal((await fetch(`${base}/${triggerId}/pause`, { method: 'POST' })).status, 200);
      assert.equal((await store.get(triggerId))?.state, 'paused');
    });

    it('recipient grant: a failed admin audit row stores no grant', async () => {
      auditFails = true;
      const res = await fetch(`${base}/recipient-grants`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ agent_id: lead, channel: 'slack', chat_id: 'C9', label: 'Sales' }),
      });
      auditFails = false;
      assert.equal(res.status, 500);
      assert.equal((await pool.query('SELECT 1 FROM agent_recipient_grants')).rowCount, 0);
    });

    it('end: a failed admin audit row keeps the trigger', async () => {
      auditFails = true;
      const res = await fetch(`${base}/${triggerId}`, { method: 'DELETE' });
      auditFails = false;
      assert.equal(res.status, 500);
      assert.ok(await store.get(triggerId));
    });
  });
});
