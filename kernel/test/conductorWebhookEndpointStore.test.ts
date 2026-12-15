import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { Pool } from 'pg';

import {
  ConductorWebhookEndpointStore,
  CONDUCTOR_VAULT_AGENT_ID,
  REDELIVERABLE_OUTCOMES,
  WebhookSecretRestoreFailedError,
  type WebhookInboundOutcome,
} from '../src/conductor/webhookEndpointStore.js';
import { ConductorWebhookSubscriptionStore } from '../src/conductor/webhookSubscriptionStore.js';
import { CommitOutcomeUnknownError } from '../src/platform/transaction.js';
import type { SecretVault } from '../src/secrets/vault.js';

// Issue #437 — the metadata-in-Postgres / secret-in-Vault split (modeled on
// DevGithubAppStore): the secret is never written to a conductor_webhook_endpoints
// column, and the inbound delivery claim is a dedupe no-op on the second call.
// Issue #1701 — plus: a row that only recorded a refusal ('disabled') is re-claimable,
// so disabling an endpoint does not permanently swallow the sender's delivery id.

interface IssuedQuery {
  sql: string;
  params: unknown[];
}

interface FakeDeliveryRow {
  outcome: WebhookInboundOutcome;
  receivedAt: Date;
}

function fakePool(): { pool: Pool; queries: IssuedQuery[]; deliveryRows: Map<string, FakeDeliveryRow> } {
  const queries: IssuedQuery[] = [];
  // Keyed `${endpointId}::${deliveryId}` — the composite (endpoint_id, delivery_id)
  // PK the real table enforces, so two endpoints can each claim their own id '1'.
  // The VALUE matters as much as the key: claim()'s primary dedupe branch reads the
  // row's `outcome`/`received_at` to decide duplicate vs. re-claim, so a fake that
  // only tracked key existence would leave that branch (and this issue) unreachable.
  const deliveryRows = new Map<string, FakeDeliveryRow>();
  const query = async (sql: string, params: unknown[] = []): Promise<{ rows: unknown[]; rowCount: number }> => {
    queries.push({ sql, params });
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s.startsWith('INSERT INTO conductor_webhook_endpoints')) {
      const [endpointId, eventId, description, createdBy] = params as [string, string, string | null, string];
      return {
        rows: [
          {
            endpoint_id: endpointId,
            event_id: eventId,
            description,
            enabled: true,
            created_by: createdBy,
            created_at: new Date(),
          },
        ],
        rowCount: 1,
      };
    }
    if (s.startsWith('BEGIN') || s.startsWith('COMMIT') || s.startsWith('ROLLBACK') || s.startsWith('SELECT pg_advisory_xact_lock')) {
      return { rows: [], rowCount: 0 };
    }
    if (s.startsWith('SELECT outcome, received_at FROM conductor_webhook_inbound_deliveries')) {
      const [endpointId, deliveryId] = params as [string, string];
      const row = deliveryRows.get(`${endpointId}::${deliveryId}`);
      return row
        ? { rows: [{ outcome: row.outcome, received_at: row.receivedAt }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (s.startsWith('SELECT COUNT(*)::text AS n FROM conductor_webhook_inbound_deliveries')) {
      const [endpointId] = params as [string];
      const prefix = `${endpointId}::`;
      const n = [...deliveryRows.keys()].filter((k) => k.startsWith(prefix)).length;
      return { rows: [{ n: String(n) }], rowCount: 1 };
    }
    if (s.startsWith('INSERT INTO conductor_webhook_inbound_deliveries')) {
      const [deliveryId, endpointId] = params as [string, string];
      const key = `${endpointId}::${deliveryId}`;
      if (deliveryRows.has(key)) return { rows: [], rowCount: 0 }; // ON CONFLICT DO NOTHING
      deliveryRows.set(key, { outcome: 'received', receivedAt: new Date() });
      return { rows: [], rowCount: 1 };
    }
    // claim()'s re-claim of an abandoned / refusal-only row.
    if (s.startsWith("UPDATE conductor_webhook_inbound_deliveries SET outcome = 'received'")) {
      const [endpointId, deliveryId] = params as [string, string];
      const key = `${endpointId}::${deliveryId}`;
      if (!deliveryRows.has(key)) return { rows: [], rowCount: 0 };
      deliveryRows.set(key, { outcome: 'received', receivedAt: new Date() });
      return { rows: [], rowCount: 1 };
    }
    // setOutcome().
    if (s.startsWith('UPDATE conductor_webhook_inbound_deliveries SET outcome = $3')) {
      const [deliveryId, endpointId, outcome] = params as [string, string, WebhookInboundOutcome];
      const key = `${endpointId}::${deliveryId}`;
      const row = deliveryRows.get(key);
      if (!row) return { rows: [], rowCount: 0 };
      deliveryRows.set(key, { outcome, receivedAt: row.receivedAt });
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  };
  const pool = { query, connect: async () => ({ query, release: () => undefined }) } as unknown as Pool;
  return { pool, queries, deliveryRows };
}

const NO_RATE_LIMIT = { limit: 1_000_000, windowMs: 60_000 };

/**
 * `pool` with scripted COMMIT answers, taken in order ('ok' once the script is
 * used up): a ROLLBACK command tag, which is what Postgres answers on an aborted
 * transaction, or a COMMIT that throws. `txidStatus` is what `txid_status` reports
 * for the unconfirmed transaction afterwards; `onLock` runs each time the
 * secret-lifecycle lock is taken, with the count so far.
 */
function scriptedCommits(
  pool: Pool,
  script: {
    commits: Array<'ok' | 'rollback_tag' | 'throws'>;
    txidStatus?: 'committed' | 'aborted' | Error;
    onLock?: (n: number) => Promise<void>;
  },
): Pool {
  let locks = 0;
  const query = async (sql: string, params: unknown[] = []): Promise<unknown> => {
    const s = sql.replace(/\s+/g, ' ').trim();
    if (s.startsWith('COMMIT')) {
      const next = script.commits.shift() ?? 'ok';
      if (next === 'throws') throw new Error('connection terminated unexpectedly');
      if (next === 'rollback_tag') return { rows: [], rowCount: 0, command: 'ROLLBACK' };
    }
    if (s.startsWith('SELECT pg_advisory_xact_lock')) await script.onLock?.((locks += 1));
    if (s.startsWith('SELECT txid_current()')) return { rows: [{ txid: '4711' }], rowCount: 1 };
    if (s.startsWith('SELECT txid_status')) {
      assert.deepEqual(params, ['4711']);
      if (script.txidStatus instanceof Error) throw script.txidStatus;
      return { rows: [{ status: script.txidStatus ?? null }], rowCount: 1 };
    }
    return (pool as unknown as { query: typeof query }).query(sql, params);
  };
  return { query, connect: async () => ({ query, release: () => undefined }) } as unknown as Pool;
}

function fakeVault(): { vault: SecretVault; written: Map<string, string> } {
  const written = new Map<string, string>();
  const vault: SecretVault = {
    set: async (agentId, key, value) => {
      written.set(`${agentId}::${key}`, value);
    },
    setMany: async () => undefined,
    get: async (agentId, key) => written.get(`${agentId}::${key}`),
    listKeys: async () => [...written.keys()],
    purge: async () => undefined,
    deleteKey: async (agentId, key) => {
      written.delete(`${agentId}::${key}`);
    },
  };
  return { vault, written };
}

describe('ConductorWebhookEndpointStore', () => {
  it('create() never writes the secret to a DB column — only to the vault', async () => {
    const { pool, queries } = fakePool();
    const { vault, written } = fakeVault();
    const store = new ConductorWebhookEndpointStore(pool, vault);

    const { endpoint, secret } = await store.create({ eventId: 'orders.created', createdBy: 'admin' });

    assert.equal(endpoint.eventId, 'orders.created');
    assert.match(secret, /^[0-9a-f]{64}$/);
    const insert = queries.find((q) => q.sql.includes('INSERT INTO conductor_webhook_endpoints'));
    assert.ok(insert);
    assert.ok(!insert!.params.includes(secret)); // the secret is not among the row's params
    assert.equal(written.get(`${CONDUCTOR_VAULT_AGENT_ID}::webhook-endpoint/${endpoint.endpointId}/secret`), secret);
  });

  it('rotateSecret() replaces the vault value and returns the new plaintext once', async () => {
    const { pool } = fakePool();
    const { vault } = fakeVault();
    const store = new ConductorWebhookEndpointStore(pool, vault);
    const { endpoint, secret: original } = await store.create({ eventId: 'orders.created', createdBy: 'admin' });

    const rotated = await store.rotateSecret(endpoint.endpointId);

    assert.notEqual(rotated, original);
    assert.equal(await store.getSecret(endpoint.endpointId), rotated);
  });

  it('a refused rotation leaves both signing keys as they were, an earlier grace secret included', async () => {
    const { pool } = fakePool();
    const { vault, written } = fakeVault();
    const store = new ConductorWebhookEndpointStore(pool, vault);
    const { endpoint, secret: first } = await store.create({ eventId: 'orders.created', createdBy: 'admin' });
    const second = await store.rotateSecret(endpoint.endpointId, 60_000);
    const keys = (): { current: string | undefined; previous: string | undefined } => ({
      current: written.get(`${CONDUCTOR_VAULT_AGENT_ID}::webhook-endpoint/${endpoint.endpointId}/secret`),
      previous: written.get(`${CONDUCTOR_VAULT_AGENT_ID}::webhook-endpoint/${endpoint.endpointId}/secret.previous`),
    });
    assert.deepEqual(keys(), { current: second, previous: first });

    for (const graceMs of [60_000, 0]) {
      await assert.rejects(
        store.rotateSecret(endpoint.endpointId, graceMs, async () => {
          throw new Error('admin_audit insert blocked');
        }),
        /admin_audit insert blocked/,
      );
      assert.deepEqual(keys(), { current: second, previous: first }, `grace ${String(graceMs)}`);
    }
  });

  describe('a rotation whose COMMIT does not confirm', () => {
    async function rotatedOnce(script: Parameters<typeof scriptedCommits>[1]): Promise<{
      store: ConductorWebhookEndpointStore;
      endpointId: string;
      first: string;
      second: string;
      keys: () => { current: string | undefined; previous: string | undefined };
      written: Map<string, string>;
      vault: SecretVault;
    }> {
      const { pool } = fakePool();
      const { vault, written } = fakeVault();
      const setup = new ConductorWebhookEndpointStore(pool, vault);
      const { endpoint, secret: first } = await setup.create({ eventId: 'orders.created', createdBy: 'admin' });
      const second = await setup.rotateSecret(endpoint.endpointId, 60_000);
      const keys = (): { current: string | undefined; previous: string | undefined } => ({
        current: written.get(`${CONDUCTOR_VAULT_AGENT_ID}::webhook-endpoint/${endpoint.endpointId}/secret`),
        previous: written.get(`${CONDUCTOR_VAULT_AGENT_ID}::webhook-endpoint/${endpoint.endpointId}/secret.previous`),
      });
      const store = new ConductorWebhookEndpointStore(scriptedCommits(pool, script), vault, { restoreRetryMs: 0 });
      return { store, endpointId: endpoint.endpointId, first, second, keys, written, vault };
    }

    it('a COMMIT answered with ROLLBACK puts both signing keys back', async () => {
      for (const graceMs of [60_000, 0]) {
        const h = await rotatedOnce({ commits: ['rollback_tag'] });
        await assert.rejects(h.store.rotateSecret(h.endpointId, graceMs), /nothing was committed/);
        assert.deepEqual(h.keys(), { current: h.second, previous: h.first }, `grace ${String(graceMs)}`);
      }
    });

    it('a COMMIT that throws on a transaction that rolled back puts both signing keys back', async () => {
      for (const graceMs of [60_000, 0]) {
        const h = await rotatedOnce({ commits: ['throws'], txidStatus: 'aborted' });
        await assert.rejects(h.store.rotateSecret(h.endpointId, graceMs), /connection terminated/);
        assert.deepEqual(h.keys(), { current: h.second, previous: h.first }, `grace ${String(graceMs)}`);
      }
    });

    it('a COMMIT that throws on a transaction that did commit hands out the new secret', async () => {
      const h = await rotatedOnce({ commits: ['throws'], txidStatus: 'committed' });
      let effects = 0;
      const rotated = await h.store.rotateSecret(h.endpointId, 60_000, async (tx) => {
        tx.afterCommit(() => { effects += 1; });
      });
      assert.deepEqual(h.keys(), { current: rotated, previous: h.second });
      assert.equal(effects, 1, 'the step did commit, so its effects run');
    });

    it('keeps the keys of a rotation that got the lock before the rolled-back one was settled', async () => {
      const later = 'a-later-rotations-secret';
      const swapKey: { now?: () => void } = {};
      const h = await rotatedOnce({
        commits: ['throws'],
        txidStatus: 'aborted',
        // The second lock is the settlement's: by then another rotation has swapped the key.
        onLock: async (n) => {
          if (n === 2) swapKey.now?.();
        },
      });
      swapKey.now = () => {
        h.written.set(`${CONDUCTOR_VAULT_AGENT_ID}::webhook-endpoint/${h.endpointId}/secret`, later);
      };
      await assert.rejects(h.store.rotateSecret(h.endpointId, 0), /connection terminated/);
      assert.equal(h.keys().current, later);
    });

    it('a rolled-back rotation whose lock cannot be taken again is reported as not restored, not as a rollback', async () => {
      let locks = 0;
      const h = await rotatedOnce({
        commits: ['rollback_tag'],
        // The first lock is the rotation's; every later one is the settlement's.
        onLock: async (n) => {
          locks = n;
          if (n > 1) throw new Error('lock not available');
        },
      });
      await assert.rejects(h.store.rotateSecret(h.endpointId, 0), WebhookSecretRestoreFailedError);
      assert.equal(locks, 4, 'the lock is tried a bounded number of times');
      assert.notEqual(h.keys().current, h.second, 'never restored without the lock');
    });

    it('a rolled-back rotation puts the keys back once the lock is taken on a later attempt', async () => {
      const h = await rotatedOnce({
        commits: ['rollback_tag'],
        onLock: async (n) => {
          if (n === 2) throw new Error('lock not available');
        },
      });
      await assert.rejects(h.store.rotateSecret(h.endpointId, 0), /nothing was committed/);
      assert.deepEqual(h.keys(), { current: h.second, previous: h.first });
    });

    it('a rolled-back rotation whose keys the vault refuses to take back is reported as not restored', async () => {
      for (const commits of [['rollback_tag'], ['throws']] as const) {
        let settling = false;
        const h = await rotatedOnce({
          commits: [...commits],
          txidStatus: 'aborted',
          onLock: async (n) => {
            settling = n > 1;
          },
        });
        const set = h.vault.set.bind(h.vault);
        h.vault.set = async (...args) => {
          if (settling) throw new Error('vault not writable');
          await set(...args);
        };
        await assert.rejects(h.store.rotateSecret(h.endpointId, 60_000), WebhookSecretRestoreFailedError, commits[0]);
        assert.notEqual(h.keys().current, h.second);
      }
    });

    it('a rolled-back rotation that puts back only the current key tries the previous one again', async () => {
      for (const lasting of [false, true]) {
        let settling = 0;
        const h = await rotatedOnce({
          commits: ['rollback_tag'],
          onLock: async (n) => {
            settling = n - 1;
          },
        });
        const before = h.keys();
        const set = h.vault.set.bind(h.vault);
        h.vault.set = async (scope, key, value) => {
          if (value === h.first && (lasting ? settling > 0 : settling === 1)) throw new Error('vault not writable');
          await set(scope, key, value);
        };
        await assert.rejects(
          h.store.rotateSecret(h.endpointId, 60_000),
          lasting ? WebhookSecretRestoreFailedError : /nothing was committed/,
        );
        if (lasting) assert.equal(h.keys().current, h.second);
        else assert.deepEqual(h.keys(), before);
      }
    });

    it('a rolled-back rotation puts the keys back when the vault takes them on a later attempt', async () => {
      let failures = 0;
      const h = await rotatedOnce({
        commits: ['rollback_tag'],
        onLock: async (n) => {
          if (n === 2) failures = 1;
        },
      });
      const set = h.vault.set.bind(h.vault);
      h.vault.set = async (...args) => {
        if (failures > 0) {
          failures -= 1;
          throw new Error('vault not writable');
        }
        await set(...args);
      };
      await assert.rejects(h.store.rotateSecret(h.endpointId, 60_000), /nothing was committed/);
      assert.deepEqual(h.keys(), { current: h.second, previous: h.first });
    });

    it('reports the rotation as failed and leaves the keys when the outcome cannot be read', async () => {
      const h = await rotatedOnce({ commits: ['throws'], txidStatus: new Error('database unreachable') });
      await assert.rejects(h.store.rotateSecret(h.endpointId, 60_000), /could not be confirmed.*rotate again/);
      assert.equal(h.keys().previous, h.second, 'the superseded secret still verifies within its grace');
      assert.notEqual(h.keys().current, h.second);
    });
  });

  it('a refused rotation whose keys the vault refuses to take back is reported as not restored', async () => {
    const { pool } = fakePool();
    const { vault, written } = fakeVault();
    const setup = new ConductorWebhookEndpointStore(pool, vault);
    const { endpoint, secret: first } = await setup.create({ eventId: 'orders.created', createdBy: 'admin' });
    let refused = false;
    const failing: SecretVault = {
      ...vault,
      // The grace secret is parked before the audit write that refuses the rotation.
      deleteKey: async (agentId, key) => {
        if (refused) throw new Error('vault not writable');
        await vault.deleteKey(agentId, key);
      },
    };
    const store = new ConductorWebhookEndpointStore(pool, failing, { restoreRetryMs: 0 });
    await assert.rejects(
      store.rotateSecret(endpoint.endpointId, 60_000, async () => {
        refused = true;
        throw new Error('admin_audit insert blocked');
      }),
      (err: unknown) => err instanceof WebhookSecretRestoreFailedError && /admin_audit insert blocked/.test(String(err.cause)),
    );
    assert.equal(written.get(`${CONDUCTOR_VAULT_AGENT_ID}::webhook-endpoint/${endpoint.endpointId}/secret`), first);
  });

  describe('a create whose step did not confirm its commit', () => {
    const unknown = async <T>(insertRow: (tx: undefined) => Promise<T>): Promise<T> => {
      await insertRow(undefined);
      throw new CommitOutcomeUnknownError(new Error('connection terminated unexpectedly'));
    };
    const rolledBack = async <T>(insertRow: (tx: undefined) => Promise<T>): Promise<T> => {
      await insertRow(undefined);
      throw new Error('audit write failed');
    };
    const subscriptionPool = {
      query: async (_sql: string, params: unknown[] = []) => ({
        rows: [{ id: params[0], url: params[1], event: params[2], description: null, enabled: true, include_context: false, created_by: params[4], created_at: new Date() }],
        rowCount: 1,
      }),
    } as unknown as Pool;

    it('keeps the endpoint secret: the row may be there', async () => {
      const { pool } = fakePool();
      const { vault, written } = fakeVault();
      const store = new ConductorWebhookEndpointStore(pool, vault);
      await assert.rejects(store.create({ eventId: 'orders.created', createdBy: 'admin' }, unknown), CommitOutcomeUnknownError);
      assert.deepEqual([...written.keys()].map((k) => k.replace(/[0-9a-f]{32}/, '<id>')), [`${CONDUCTOR_VAULT_AGENT_ID}::webhook-endpoint/<id>/secret`]);
      await assert.rejects(store.create({ eventId: 'orders.created', createdBy: 'admin' }, rolledBack), /audit write failed/);
      assert.equal(written.size, 1, 'a confirmed rollback still removes its secret');
    });

    it('keeps the subscription secret: the row may be there', async () => {
      const { vault, written } = fakeVault();
      const store = new ConductorWebhookSubscriptionStore(subscriptionPool, vault);
      const input = { url: 'https://example.com/hook', event: 'run.completed', createdBy: 'admin' };
      await assert.rejects(store.create(input, unknown), CommitOutcomeUnknownError);
      assert.equal(written.size, 1);
      await assert.rejects(store.create(input, rolledBack), /audit write failed/);
      assert.equal(written.size, 1, 'a confirmed rollback still removes its secret');
    });
  });

  it('create() leaves no secret behind when the vault rejects the write', async () => {
    const { pool, queries } = fakePool();
    const { vault, written } = fakeVault();
    // As the file vault does: the key is in memory before the persist that fails.
    const rejecting: SecretVault = {
      ...vault,
      set: async (agentId, key, value) => {
        await vault.set(agentId, key, value);
        throw new Error('vault file not writable');
      },
    };
    const store = new ConductorWebhookEndpointStore(pool, rejecting);

    await assert.rejects(store.create({ eventId: 'orders.created', createdBy: 'admin' }), /vault file not writable/);

    assert.equal(written.size, 0);
    assert.equal(queries.some((q) => q.sql.includes('INSERT INTO conductor_webhook_endpoints')), false);
  });

  it('claim() dedupes a redelivered id (second claim on the same id is a duplicate)', async () => {
    const { pool } = fakePool();
    const { vault } = fakeVault();
    const store = new ConductorWebhookEndpointStore(pool, vault);

    const first = await store.claim('delivery-1', 'ep-1', NO_RATE_LIMIT);
    const second = await store.claim('delivery-1', 'ep-1', NO_RATE_LIMIT);

    assert.equal(first, 'claimed');
    assert.equal(second, 'duplicate');
  });

  it('claim() scopes dedupe per endpoint — two endpoints can each claim the same delivery id', async () => {
    // Regression for the global-PK bug: endpoint B's delivery '1' must NOT be
    // misread as a dupe of endpoint A's delivery '1'.
    const { pool } = fakePool();
    const { vault } = fakeVault();
    const store = new ConductorWebhookEndpointStore(pool, vault);

    const a = await store.claim('shared-id', 'ep-a', NO_RATE_LIMIT);
    const b = await store.claim('shared-id', 'ep-b', NO_RATE_LIMIT);

    assert.equal(a, 'claimed');
    assert.equal(b, 'claimed');
  });

  it('claim() rate-limits an endpoint once its rolling-window cap is reached', async () => {
    const { pool } = fakePool();
    const { vault } = fakeVault();
    const store = new ConductorWebhookEndpointStore(pool, vault);
    const cap = { limit: 2, windowMs: 60_000 };

    const first = await store.claim('d-1', 'ep-1', cap);
    const second = await store.claim('d-2', 'ep-1', cap);
    const third = await store.claim('d-3', 'ep-1', cap);

    assert.equal(first, 'claimed');
    assert.equal(second, 'claimed');
    assert.equal(third, 'rate_limited');
  });

  it('claim() rate limit is per endpoint — a busy endpoint does not throttle another', async () => {
    const { pool } = fakePool();
    const { vault } = fakeVault();
    const store = new ConductorWebhookEndpointStore(pool, vault);
    const cap = { limit: 1, windowMs: 60_000 };

    const busy = await store.claim('d-1', 'ep-busy', cap);
    const throttled = await store.claim('d-2', 'ep-busy', cap);
    const other = await store.claim('d-1', 'ep-other', cap);

    assert.equal(busy, 'claimed');
    assert.equal(throttled, 'rate_limited');
    assert.equal(other, 'claimed');
  });

  it('a rate-limited claim inserts no row — retrying the same delivery id costs nothing extra', async () => {
    const { pool, deliveryRows } = fakePool();
    const { vault } = fakeVault();
    const store = new ConductorWebhookEndpointStore(pool, vault);
    const cap = { limit: 0, windowMs: 60_000 };

    const result = await store.claim('d-1', 'ep-1', cap);

    assert.equal(result, 'rate_limited');
    assert.equal(deliveryRows.size, 0);
  });

  // Issue #1701 — a request answered 200 {"outcome":"disabled"} was still written to
  // the ledger, and the dedupe check looked only at the key, so the sender's honest
  // retry after the endpoint was enabled again was answered 'duplicate' and no run
  // ever started: the event was lost silently.
  describe('claim() after a delivery that only recorded a refusal (#1701)', () => {
    it('only a refusal is redeliverable — the set is exactly { disabled }', () => {
      // Pins the triage the constant documents: every other outcome either ran emit()
      // ('started', 'no_subscribers'), is the sender's to fix ('invalid_payload'),
      // never becomes a row's outcome ('duplicate') or writes no row ('rate_limited').
      assert.deepEqual([...REDELIVERABLE_OUTCOMES].sort(), ['disabled']);
    });

    it("re-claims a 'disabled' row instead of reporting it as a duplicate", async () => {
      const { pool, deliveryRows } = fakePool();
      const { vault } = fakeVault();
      const store = new ConductorWebhookEndpointStore(pool, vault);

      // Endpoint disabled: the route claims the id, then finalizes 'disabled'.
      assert.equal(await store.claim('d7', 'ep-1', NO_RATE_LIMIT), 'claimed');
      await store.setOutcome('d7', 'ep-1', 'disabled');
      assert.equal(deliveryRows.get('ep-1::d7')?.outcome, 'disabled');

      // Endpoint enabled again, sender redelivers the SAME id — must be processable.
      const retried = await store.claim('d7', 'ep-1', NO_RATE_LIMIT);

      assert.equal(retried, 'claimed', "a delivery refused as 'disabled' must not consume the delivery id");
      assert.equal(deliveryRows.size, 1, 're-claiming must reuse the row, not insert a second one');
      assert.equal(deliveryRows.get('ep-1::d7')?.outcome, 'received', 're-claim resets the row to in-flight');
    });

    it('re-claims immediately — no staleness window, unlike abandoned-in-flight recovery', async () => {
      const { pool, deliveryRows } = fakePool();
      const { vault } = fakeVault();
      const store = new ConductorWebhookEndpointStore(pool, vault);

      await store.claim('d7', 'ep-1', NO_RATE_LIMIT);
      await store.setOutcome('d7', 'ep-1', 'disabled');
      // received_at is "now": a staleness-gated re-claim would still answer 'duplicate'.
      deliveryRows.set('ep-1::d7', { outcome: 'disabled', receivedAt: new Date() });

      assert.equal(await store.claim('d7', 'ep-1', NO_RATE_LIMIT), 'claimed');
    });

    it("still reports a duplicate for an outcome that DID process the event ('started', 'no_subscribers')", async () => {
      const { pool } = fakePool();
      const { vault } = fakeVault();
      const store = new ConductorWebhookEndpointStore(pool, vault);

      await store.claim('d-started', 'ep-1', NO_RATE_LIMIT);
      await store.setOutcome('d-started', 'ep-1', 'started');
      await store.claim('d-empty', 'ep-1', NO_RATE_LIMIT);
      await store.setOutcome('d-empty', 'ep-1', 'no_subscribers');

      // emit() already ran for both — re-claiming would re-route a handled event.
      assert.equal(await store.claim('d-started', 'ep-1', NO_RATE_LIMIT), 'duplicate');
      assert.equal(await store.claim('d-empty', 'ep-1', NO_RATE_LIMIT), 'duplicate');
    });
  });
});
