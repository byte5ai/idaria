/**
 * ADR-0389 item 12, ADR 0482 — room access against a real Postgres and real
 * transactions: the binding routes, the room access and both stores are the
 * real ones, so a step that fails rolls back what Postgres rolls back.
 *
 * Skips cleanly when no test Postgres is reachable.
 */
import { strict as assert } from 'node:assert';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import type { ChatRoster, ChatRosterMember } from '@idaria/channel-sdk';
import express from 'express';
import { Pool } from 'pg';

import type { AgentRuntimeRegistry } from '@idaria/orchestrator';

import { ConfigStore } from '../packages/harness-agent-runtime/src/registry/configStore.js';
import { applyCoreMigrations } from '../packages/harness-agent-runtime/src/registry/migrator.js';
import {
  ManagementRouter,
  type RoutingAgentRecord,
  type RoutingView,
} from '../packages/harness-agent-runtime/src/routing/managementRouter.js';
import { RoomAccess } from '../src/agentTeams/roomAccess.js';
import { RoomAccessIndex } from '../src/agentTeams/roomAccessIndex.js';
import { RoomAccessStore } from '../src/agentTeams/roomAccessStore.js';
import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import { ChannelDirectoryRegistry } from '../src/channels/channelDirectoryRegistry.js';
import { withTransaction, type Transaction } from '../src/platform/transaction.js';
import { createAdminChannelsRouter } from '../src/routes/adminChannels.js';
import { probePgTest } from './_helpers/pgTestDb.js';
import { signIn } from './_helpers/requestIdentity.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'roomAccessStep',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const SCHEMA = `room_access_step_${String(process.pid)}`;
const CHANNEL = 'teams';
const CHAT = '19:chat@thread.v2';
const MARTA = 'user:marta@example.org';
const OLGA = 'user:olga@example.org';
const BOB = 'user:bob@example.org';
const ALICE = 'user:alice@example.org';

const person = (name: string): ChatRosterMember => ({
  userRef: { kind: 'teams-aad', id: `oid-${name}`, displayName: name, email: `${name}@example.org` },
});
const complete = (...names: string[]): ChatRoster => ({
  chatType: 'group',
  participants: names.map(person),
  partial: false,
  status: 'complete',
});
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

describe('room access in real steps (pg, ADR-0389 item 12, ADR 0482)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let config: ConfigStore;
  let rooms: RoomAccessStore;
  let mgmt: { id: string; slug: string };

  /** What the test world answers; reset before every test. */
  let roster: () => ChatRoster | Promise<ChatRoster>;
  let mayUse: Set<string>;
  let roomAuditFails: boolean;
  let audits: AuditEntryInput[];

  const audit = {
    record: async (entry: AuditEntryInput, _tx?: Transaction): Promise<void> => {
      if (roomAuditFails && entry.action === 'agent.room_access') throw new Error('audit insert failed');
      audits.push(entry);
    },
  };

  /** The real room access over `store` (the real one, or a wrapper that holds a step open). */
  const accessOver = (store: ConstructorParameters<typeof RoomAccess>[0]['store'], index?: RoomAccessIndex): RoomAccess =>
    new RoomAccess({
      store,
      presence: { note: async () => undefined, noteUncovered: async () => undefined, presentIn: async () => [] },
      getRoster: async () => roster(),
      agentById: (id) => (id === mgmt.id ? mgmt : undefined),
      ownChannelKey: () => 'bot:mgmt',
      identityOwnerFor: () => undefined,
      mayGive: (_agentId, sender) => mayUse.has(sender.principal),
      onChanged: async () => index?.refresh(),
      audit: (entry, tx) => audit.record(entry, tx),
      transaction: (work) => withTransaction(pool, work),
    });

  const openPrincipals = async (): Promise<string[]> =>
    (await rooms.openIn({ channelType: CHANNEL, rooms: [CHAT] }, mgmt.id)).map((row) => row.principal).sort();

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 6, options: `-c search_path=${SCHEMA},public` });
    await applyCoreMigrations(pool, () => undefined, MIGRATIONS_DIR);
    config = new ConfigStore(pool);
    rooms = new RoomAccessStore(pool);
    const agent = await config.createAgent({ slug: 'management', name: 'Management' });
    mgmt = { id: agent.id, slug: agent.slug };
  });

  after(async () => {
    await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`).catch(() => undefined);
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query('DELETE FROM chat_room_access');
    await pool.query('DELETE FROM channel_bindings');
    roster = () => complete('marta', 'bob');
    mayUse = new Set([MARTA]);
    roomAuditFails = false;
    audits = [];
  });

  it('two refreshes of one room at the same time leave the roster of one of them', async () => {
    const answers = [complete('alice'), complete('bob')];
    roster = () => answers.shift() ?? complete();
    // Both steps have written their people before either reads the open
    // rows, unless one of them waits for the other.
    let covers = 0;
    let bothCovered!: () => void;
    const haveBothCovered = new Promise<void>((done) => { bothCovered = done; });
    const access = accessOver({
      lockRoster: (...args) => rooms.lockRoster(...args),
      bindingNames: (...args) => rooms.bindingNames(...args),
      endIn: (...args) => rooms.endIn(...args),
      endOfAgent: (...args) => rooms.endOfAgent(...args),
      cover: async (...args) => {
        const stored = await rooms.cover(...args);
        covers += 1;
        if (covers === 2) bothCovered();
        return stored;
      },
      openIn: async (...args) => {
        await Promise.race([haveBothCovered, pause(400)]);
        return rooms.openIn(...args);
      },
    });
    const place = { channelType: CHANNEL, chatId: CHAT };
    const [first, second] = await Promise.all([
      access.refreshByAdmin(place, mgmt, MARTA, {}),
      access.refreshByAdmin(place, mgmt, MARTA, {}),
    ]);
    assert.equal(first.outcome, 'granted');
    assert.equal(second.outcome, 'granted');
    const open = await openPrincipals();
    assert.equal(open.length, 1, `one roster stays open, not both: ${open.join(', ')}`);
    assert.ok(open[0] === ALICE || open[0] === BOB);
  });

  it('a binding that is gone gives nobody anything; a removal waits for a cover in flight and ends its rows', async () => {
    const place = { channelType: CHANNEL, chatId: CHAT };
    // No binding: nothing is covered.
    const refused = await accessOver(rooms).onBound(place, mgmt, MARTA, {});
    assert.equal(refused.status, 'roster_unavailable');
    assert.deepEqual(await openPrincipals(), []);

    await config.createChannelBinding(mgmt.id, { channelType: CHANNEL, channelKey: CHAT });
    let covered!: () => void;
    const hasCovered = new Promise<void>((done) => { covered = done; });
    let finish!: () => void;
    const mayFinish = new Promise<void>((done) => { finish = done; });
    // The cover has written its rows and its step is still open.
    const access = accessOver({
      lockRoster: (...args) => rooms.lockRoster(...args),
      bindingNames: (...args) => rooms.bindingNames(...args),
      endIn: (...args) => rooms.endIn(...args),
      endOfAgent: (...args) => rooms.endOfAgent(...args),
      cover: (...args) => rooms.cover(...args),
      openIn: async (...args) => {
        covered();
        await mayFinish;
        return rooms.openIn(...args);
      },
    });
    const bound = access.onBound(place, mgmt, MARTA, {});
    await hasCovered;
    let removed = false;
    const unbind = withTransaction(pool, async (tx) => {
      const row = await config.removeChannelBinding(CHANNEL, CHAT, tx);
      removed = true;
      if (row) await accessOver(rooms).onUnbound(CHANNEL, CHAT, row.agentId, {}, tx);
    });
    await pause(250);
    assert.equal(removed, false, 'the removal waits for the step that covers the binding\'s roster');
    finish();
    assert.equal((await bound).status, 'granted');
    await unbind;
    assert.equal(await config.resolveBinding(CHANNEL, CHAT), undefined);
    assert.deepEqual(await openPrincipals(), [], 'no row of the binding outlives it');
  });

  describe('through the binding route', () => {
    let server: Server;
    let url: string;
    let admin: string;
    let index: RoomAccessIndex;

    before(async () => {
      index = new RoomAccessIndex({ store: rooms });
      const access = accessOver(rooms, index);
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        signIn(req, { email: admin });
        next();
      });
      app.use(
        '/api/v1/admin/channels',
        createAdminChannelsRouter({
          getConfigStore: () => config,
          getRegistry: () => ({ reload: async () => undefined }) as unknown as AgentRuntimeRegistry,
          getDirectoryRegistry: () => new ChannelDirectoryRegistry(),
          getAudit: () => audit,
          roomAccess: () => access,
          transaction: (work) => withTransaction(pool, work),
        }),
      );
      server = await new Promise<Server>((done) => {
        const s = app.listen(0, '127.0.0.1', () => done(s));
      });
      url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/admin/channels/binding`;
    });

    after(() => {
      server?.close();
    });

    const put = (slug: string | null): Promise<Response> =>
      fetch(url, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel_type: CHANNEL, channel_key: CHAT, agent_slug: slug }),
      });

    /** Is a message of `principal` in the chat answered by the agent the chat is bound to? */
    const served = async (principal: string): Promise<boolean> => {
      const binding = await config.resolveBinding(CHANNEL, CHAT);
      const record: RoutingAgentRecord = {
        id: mgmt.id,
        slug: mgmt.slug,
        displayName: 'Management',
        status: 'enabled',
        deleted: false,
        availableToEveryone: false,
        availableChannels: null,
        availablePrincipals: [...mayUse],
        bindable: true,
        defaultable: true,
      };
      const view: RoutingView = {
        agentById: (id) => (id === mgmt.id ? record : undefined),
        agentBySlug: (slug) => (slug === mgmt.slug ? record : undefined),
        identityOwner: () => undefined,
        bindingOwner: (_type, key) => (key === CHAT ? binding?.agentId : undefined),
        selectionOwner: () => undefined,
        defaultEntries: () => [],
      };
      await index.refresh();
      const outcome = new ManagementRouter({
        view,
        roomAccess: (agentId, channelType, room, p) => index.giversOf(agentId, channelType, room, p),
      }).route({ channelType: CHANNEL, channelKey: CHAT, principal });
      return outcome.kind === 'agent';
    };

    for (const refusal of ['roster_unavailable', 'inviter_not_available'] as const) {
      it(`a clear whose room-access audit row fails keeps binding and access; cleared again and rebound with ${refusal}, the person stays out`, async () => {
        admin = 'marta@example.org';
        const drawn = (await (await put('management')).json()) as { roomAccess?: { status: string; covered: number } };
        assert.deepEqual(drawn.roomAccess, { status: 'granted', covered: 2, notCovered: 0 });
        assert.equal(await served(BOB), true, 'the binding gave Bob the agent');

        // The clear ends the access in its step; the audit row of that end fails.
        roomAuditFails = true;
        assert.equal((await put(null)).status, 500);
        assert.equal((await config.resolveBinding(CHANNEL, CHAT))?.agentId, mgmt.id, 'the binding stays');
        assert.deepEqual(await openPrincipals(), [BOB, MARTA], 'and so does the access it gave');

        // The retried clear finds the binding and ends the access.
        roomAuditFails = false;
        const cleared = await put(null);
        assert.equal(cleared.status, 200);
        assert.equal(((await cleared.json()) as { cleared: boolean }).cleared, true);
        assert.deepEqual(await openPrincipals(), []);
        assert.equal(await served(BOB), false);
        assert.ok(
          audits.some((a) => a.action === 'agent.room_access' && (a.after as { event?: string }).event === 'ended'),
          'the end of the access is in the audit trail',
        );

        // Bound to the same agent again, and the new binding covers nobody.
        // Marta, who gave the old access, may still use the agent.
        if (refusal === 'roster_unavailable') {
          roster = () => {
            throw new Error('graph down');
          };
        } else {
          admin = 'olga@example.org';
        }
        const again = await put('management');
        assert.equal(again.status, 200);
        const body = (await again.json()) as { bound_to?: string; roomAccess?: { status: string } };
        assert.equal(body.bound_to, 'management');
        assert.equal(body.roomAccess?.status, refusal);
        assert.equal(mayUse.has(MARTA), true);
        assert.equal(mayUse.has(OLGA), false);
        assert.deepEqual(await openPrincipals(), []);
        assert.equal(await served(BOB), false, 'Bob is not let in by the access the removed binding gave');
      });
    }
  });
});
