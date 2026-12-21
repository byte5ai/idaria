import { describe, it, before, after, beforeEach } from 'node:test';
import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';

import {
  VaultBackedPluginSourceConfigStore,
  InMemoryPluginSourceSettings,
  PluginSourceConfigError,
  seedPluginSourcesOnFirstBoot,
  DEFAULT_PLUGIN_SOURCE,
  PLUGIN_SOURCE_VAULT_OWNER,
  SETTING_PLUGIN_SOURCE_LIST,
  type PluginSourceConfigStore,
} from '../src/plugins/pluginSourceConfigStore.js';
import { InMemorySecretVault } from '../src/secrets/vault.js';
import { PluginSourceClient } from '../src/plugins/pluginSourceClient.js';
import { createAdminPluginSourcesRouter } from '../src/routes/adminPluginSources.js';
import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import { pluginSourceSeedFromEnv } from '../src/config.js';
import { listenLoopback } from './_helpers/listenLoopback.js';
import { signIn } from './_helpers/requestIdentity.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { CommitOutcomeUnknownError, type Transaction } from '../src/platform/transaction.js';

function freshStore(): {
  store: VaultBackedPluginSourceConfigStore;
  settings: InMemoryPluginSourceSettings;
  vault: InMemorySecretVault;
} {
  const settings = new InMemoryPluginSourceSettings();
  const vault = new InMemorySecretVault();
  const store = new VaultBackedPluginSourceConfigStore({ settings, vault });
  return { store, settings, vault };
}

// --- store -----------------------------------------------------------------

describe('VaultBackedPluginSourceConfigStore', () => {
  it('adds a source and lists it (no token)', async () => {
    const { store } = freshStore();
    await store.add({ name: 'pub', url: 'https://hub.test' });
    assert.deepEqual(await store.listPublic(), [
      { name: 'pub', url: 'https://hub.test', has_token: false },
    ]);
    assert.deepEqual(await store.list(), [{ name: 'pub', url: 'https://hub.test' }]);
  });

  it('stores a token in the vault, never in settings', async () => {
    const { store, settings, vault } = freshStore();
    await store.add({ name: 'priv', url: 'https://priv.test', token: 'sek' });

    // listPublic only flags presence
    assert.deepEqual(await store.listPublic(), [
      { name: 'priv', url: 'https://priv.test', has_token: true },
    ]);
    // list() resolves the token for the client
    assert.equal((await store.list())[0]!.token, 'sek');
    // the token lives in the vault under the synthetic owner
    const [key] = await vault.listKeys(PLUGIN_SOURCE_VAULT_OWNER);
    assert.equal(await vault.get(PLUGIN_SOURCE_VAULT_OWNER, key!), 'sek');
    // the persisted settings blob contains NO token
    const raw = await settings.get<unknown>(SETTING_PLUGIN_SOURCE_LIST);
    assert.ok(!JSON.stringify(raw).includes('sek'), 'token must not be in settings');
  });

  it('rejects duplicates, bad names and bad urls', async () => {
    const { store } = freshStore();
    await store.add({ name: 'pub', url: 'https://hub.test' });
    await assert.rejects(
      () => store.add({ name: 'pub', url: 'https://other.test' }),
      (e: unknown) => e instanceof PluginSourceConfigError && e.status === 409,
    );
    await assert.rejects(
      () => store.add({ name: 'bad name!', url: 'https://x.test' }),
      (e: unknown) => e instanceof PluginSourceConfigError && e.code === 'source_config.invalid_name',
    );
    await assert.rejects(
      () => store.add({ name: 'ok', url: 'ftp://nope' }),
      (e: unknown) => e instanceof PluginSourceConfigError && e.code === 'source_config.invalid_url',
    );
  });

  it('updates url and toggles the token', async () => {
    const { store, vault } = freshStore();
    await store.add({ name: 'r', url: 'https://a.test' });

    await store.update('r', { url: 'https://b.test' });
    assert.equal((await store.listPublic())[0]!.url, 'https://b.test');

    await store.update('r', { token: 'tok' });
    assert.deepEqual(await store.listPublic(), [{ name: 'r', url: 'https://b.test', has_token: true }]);
    assert.equal((await store.list())[0]!.token, 'tok');

    await store.update('r', { token: null });
    assert.equal((await store.listPublic())[0]!.has_token, false);
    assert.deepEqual(await vault.listKeys(PLUGIN_SOURCE_VAULT_OWNER), []);
  });

  it('a replaced token leaves the vault with one stored token, also after the source is removed', async () => {
    const { store, vault } = freshStore();
    await store.add({ name: 'r', url: 'https://a.test', token: 'first' });
    await store.update('r', { token: 'second' });
    assert.equal((await store.list())[0]!.token, 'second');
    assert.equal((await vault.listKeys(PLUGIN_SOURCE_VAULT_OWNER)).length, 1);
    await store.remove('r');
    assert.deepEqual(await vault.listKeys(PLUGIN_SOURCE_VAULT_OWNER), []);
  });

  it('404s on update/remove of an unknown source', async () => {
    const { store } = freshStore();
    await assert.rejects(
      () => store.update('ghost', { url: 'https://x.test' }),
      (e: unknown) => e instanceof PluginSourceConfigError && e.status === 404,
    );
    await assert.rejects(
      () => store.remove('ghost'),
      (e: unknown) => e instanceof PluginSourceConfigError && e.status === 404,
    );
  });

  it('removes a source and its token', async () => {
    const { store, vault } = freshStore();
    await store.add({ name: 'r', url: 'https://a.test', token: 'tok' });
    await store.remove('r');
    assert.deepEqual(await store.listPublic(), []);
    assert.equal(await vault.get(PLUGIN_SOURCE_VAULT_OWNER, 'r'), undefined);
  });
});

// --- seeding ---------------------------------------------------------------

describe('VaultBackedPluginSourceConfigStore · overlapping changes', () => {
  /** A store over a database-like list (a failed step puts it back) and a recorder a test can hold open. */
  function steppedStore(): {
    store: VaultBackedPluginSourceConfigStore;
    vault: InMemorySecretVault;
    hold: () => { recorder: () => Promise<void>; reached: Promise<void>; fail: () => void; pass: () => void };
  } {
    let stored: unknown = null;
    const settings = {
      get: async <T,>(): Promise<T | null> => (stored === null ? null : (JSON.parse(JSON.stringify(stored)) as T)),
      set: async (_key: string, value: unknown): Promise<void> => {
        stored = JSON.parse(JSON.stringify(value));
      },
    };
    const vault = new InMemorySecretVault();
    const store = new VaultBackedPluginSourceConfigStore({
      settings,
      vault,
      transaction: inMemoryTransaction(() => {
        const was = stored;
        return () => {
          stored = was;
        };
      }),
    });
    const hold = () => {
      let reachedNow: () => void = () => undefined;
      const reached = new Promise<void>((resolve) => {
        reachedNow = resolve;
      });
      let settle: { fail: () => void; pass: () => void } = { fail: () => undefined, pass: () => undefined };
      const outcome = new Promise<void>((resolve, reject) => {
        settle = { pass: resolve, fail: () => reject(new Error('audit db down')) };
      });
      return {
        recorder: async () => {
          reachedNow();
          await outcome;
        },
        reached,
        ...settle,
      };
    };
    return { store, vault, hold };
  }

  it('a failed token change does not put the old token back over a later, successful one', async () => {
    const { store, vault, hold } = steppedStore();
    await store.add({ name: 'priv', url: 'https://priv.test', token: 'first' });
    const failing = hold();
    const refused = store.update('priv', { token: 'refused' }, failing.recorder);
    await failing.reached;
    const accepted = store.update('priv', { token: 'accepted' });
    failing.fail();
    await assert.rejects(refused, /audit db down/);
    await accepted;
    assert.equal((await store.list())[0]!.token, 'accepted');
    assert.equal((await vault.listKeys(PLUGIN_SOURCE_VAULT_OWNER)).length, 1);
  });

  it('a failed token change whose vault clean-up also fails leaves the old token stored for the next start', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { store, vault, hold } = steppedStore();
    await store.add({ name: 'priv', url: 'https://priv.test', token: 'first' });
    // The vault takes the replacement and is not writable after that:
    // nothing can be put back or deleted.
    const set = vault.set.bind(vault);
    let writable = true;
    t.mock.method(vault, 'set', async (owner: string, key: string, value: string) => {
      if (!writable) throw new Error('vault file not writable');
      writable = false;
      await set(owner, key, value);
    });
    t.mock.method(vault, 'deleteKey', async () => {
      throw new Error('vault file not writable');
    });
    const failing = hold();
    const refused = store.update('priv', { token: 'refused' }, failing.recorder);
    await failing.reached;
    failing.fail();
    await assert.rejects(refused, /audit db down/);

    // A restarted process reads the stored list and the stored vault.
    const stored = await Promise.all(
      (await vault.listKeys(PLUGIN_SOURCE_VAULT_OWNER)).map((key) => vault.get(PLUGIN_SOURCE_VAULT_OWNER, key)),
    );
    assert.ok(stored.includes('first'), 'the old token is not overwritten');
    assert.deepEqual(await store.list(), [{ name: 'priv', url: 'https://priv.test', token: 'first' }]);
  });

  it('a token change whose step fails after its commit went through keeps the token the list names', async (t) => {
    t.mock.method(console, 'error', () => {});
    const settings = new InMemoryPluginSourceSettings();
    const vault = new InMemorySecretVault();
    let breakAfterCommit = false;
    const store = new VaultBackedPluginSourceConfigStore({
      settings,
      vault,
      transaction: async (work) => {
        const result = await inMemoryTransaction()(work);
        if (breakAfterCommit) throw new Error('connection lost on COMMIT');
        return result;
      },
    });
    await store.add({ name: 'priv', url: 'https://priv.test', token: 'first' });
    breakAfterCommit = true;
    await assert.rejects(store.update('priv', { token: 'second' }), /connection lost/);
    assert.equal((await store.list())[0]!.token, 'second');
  });

  it('a creation that committed unanswered keeps its token', async (t) => {
    t.mock.method(console, 'error', () => {});
    const settings = new InMemoryPluginSourceSettings();
    const vault = new InMemorySecretVault();
    const store = new VaultBackedPluginSourceConfigStore({
      settings,
      vault,
      transaction: async (work) => {
        await inMemoryTransaction()(work);
        throw new Error('connection lost on COMMIT');
      },
    });
    await assert.rejects(store.add({ name: 'priv', url: 'https://priv.test', token: 'first' }), /connection lost/);
    assert.deepEqual(await store.list(), [{ name: 'priv', url: 'https://priv.test', token: 'first' }]);
  });

  it('a creation with an unknown commit outcome keeps its token', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { vault } = steppedStore();
    const settings = new InMemoryPluginSourceSettings();
    const store = new VaultBackedPluginSourceConfigStore({
      settings,
      vault,
      // The step's rows are not visible when the store looks: the commit may
      // still go through afterwards.
      transaction: async (work) => {
        await work({ db: { query: async () => ({ rows: [] }) }, afterCommit: () => undefined } as unknown as Transaction);
        const written = await settings.get<unknown>(SETTING_PLUGIN_SOURCE_LIST);
        await settings.set(SETTING_PLUGIN_SOURCE_LIST, []);
        queueMicrotask(() => void settings.set(SETTING_PLUGIN_SOURCE_LIST, written));
        throw new CommitOutcomeUnknownError(new Error('connection lost on COMMIT'));
      },
    });
    await assert.rejects(store.add({ name: 'priv', url: 'https://priv.test', token: 'first' }), CommitOutcomeUnknownError);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(await store.list(), [{ name: 'priv', url: 'https://priv.test', token: 'first' }]);
  });

  it('a rolled-back creation drops its token, unless the list is unreadable', async (t) => {
    t.mock.method(console, 'error', () => {});
    const { store, vault } = steppedStore();
    await assert.rejects(
      store.add({ name: 'priv', url: 'https://priv.test', token: 'first' }, async () => {
        throw new Error('audit db down');
      }),
      /audit db down/,
    );
    assert.deepEqual(await vault.listKeys(PLUGIN_SOURCE_VAULT_OWNER), []);
    assert.deepEqual(await store.list(), []);

    const settings = new InMemoryPluginSourceSettings();
    let readable = true;
    const unreadable = new VaultBackedPluginSourceConfigStore({
      settings: {
        get: <T,>(key: string): Promise<T | null> =>
          readable ? settings.get<T>(key) : Promise.reject(new Error('settings unreadable')),
        set: (key, value) => settings.set(key, value),
      },
      vault,
      transaction: async (work) => {
        await inMemoryTransaction()(work);
        readable = false;
        throw new Error('connection lost on COMMIT');
      },
    });
    await assert.rejects(unreadable.add({ name: 'priv', url: 'https://priv.test', token: 'first' }), /connection lost/);
    readable = true;
    assert.deepEqual(await unreadable.list(), [{ name: 'priv', url: 'https://priv.test', token: 'first' }]);
  });

  it('the clean-up of a removal does not delete the token of a source added again under its name', async () => {
    const { store, vault, hold } = steppedStore();
    await store.add({ name: 'priv', url: 'https://priv.test', token: 'first' });
    const removing = hold();
    const removed = store.remove('priv', removing.recorder);
    await removing.reached;
    const addedAgain = store.add({ name: 'priv', url: 'https://priv.test', token: 'second' });
    removing.pass();
    await removed;
    await addedAgain;
    assert.equal((await vault.listKeys(PLUGIN_SOURCE_VAULT_OWNER)).length, 1);
    assert.equal((await store.list())[0]!.token, 'second');
  });

  it('the list for the live client waits for an open token change and never carries a refused token', async () => {
    const { store, hold } = steppedStore();
    await store.add({ name: 'priv', url: 'https://priv.test', token: 'first' });
    const failing = hold();
    const refused = store.update('priv', { token: 'refused' }, failing.recorder);
    await failing.reached;
    const listed = store.list();
    failing.fail();
    await assert.rejects(refused, /audit db down/);
    assert.equal((await listed)[0]!.token, 'first');
  });

  it('a vault write that holds the new token and then fails leaves the old token for the live client', async () => {
    /** Like the file vault: the value is in memory before the write that fails. */
    class HalfWritingVault extends InMemorySecretVault {
      failNext = false;
      override async set(owner: string, key: string, value: string): Promise<void> {
        await super.set(owner, key, value);
        if (this.failNext) {
          this.failNext = false;
          throw new Error('vault file not writable');
        }
      }
    }
    const vault = new HalfWritingVault();
    const store = new VaultBackedPluginSourceConfigStore({ settings: new InMemoryPluginSourceSettings(), vault });
    await store.add({ name: 'priv', url: 'https://priv.test', token: 'first' });

    vault.failNext = true;
    await assert.rejects(store.update('priv', { token: 'refused' }), /vault file not writable/);
    const keys = await vault.listKeys(PLUGIN_SOURCE_VAULT_OWNER);
    assert.equal(keys.length, 1);
    assert.equal(await vault.get(PLUGIN_SOURCE_VAULT_OWNER, keys[0]!), 'first');
    // A later change of the same source rebuilds the client from this list.
    await store.update('priv', { url: 'https://priv2.test' });
    assert.deepEqual(await store.list(), [{ name: 'priv', url: 'https://priv2.test', token: 'first' }]);

    vault.failNext = true;
    await assert.rejects(store.add({ name: 'other', url: 'https://other.test', token: 'refused' }), /vault file not writable/);
    assert.equal(await vault.get(PLUGIN_SOURCE_VAULT_OWNER, 'other'), undefined);
    assert.deepEqual((await store.listPublic()).map((r) => r.name), ['priv']);
  });
});

describe('seedPluginSourcesOnFirstBoot', () => {
  it('seeds the public default on first boot when PLUGIN_SOURCES is unset', async () => {
    const { store } = freshStore();
    await seedPluginSourcesOnFirstBoot(store, undefined, () => {});
    const list = await store.listPublic();
    assert.equal(list.length, 1);
    assert.equal(list[0]!.name, DEFAULT_PLUGIN_SOURCE.name);
    assert.equal(list[0]!.url, DEFAULT_PLUGIN_SOURCE.url);
  });

  it('seeds from the env seed when provided', async () => {
    const { store } = freshStore();
    await seedPluginSourcesOnFirstBoot(
      store,
      [{ name: 'corp', url: 'https://corp.hub', token: 't' }],
      () => {},
    );
    const list = await store.listPublic();
    assert.deepEqual(list, [{ name: 'corp', url: 'https://corp.hub', has_token: true }]);
  });

  it('is a no-op when sources already exist', async () => {
    const { store } = freshStore();
    await store.add({ name: 'existing', url: 'https://x.test' });
    await seedPluginSourcesOnFirstBoot(store, undefined, () => {});
    const list = await store.listPublic();
    assert.equal(list.length, 1);
    assert.equal(list[0]!.name, 'existing');
  });

  // #1483 — the seeder could not tell a first boot from a deliberate removal.
  it('does not re-seed a list the admin emptied', async () => {
    const { store } = freshStore();
    await seedPluginSourcesOnFirstBoot(store, undefined, () => {});
    await store.remove(DEFAULT_PLUGIN_SOURCE.name);
    // next boot
    await seedPluginSourcesOnFirstBoot(store, undefined, () => {});
    assert.deepEqual(await store.listPublic(), []);
  });

  it("PLUGIN_SOURCES='[]' starts without a source, and stays so", async () => {
    const { store, settings } = freshStore();
    const seed = pluginSourceSeedFromEnv('[]', () => {});
    assert.deepEqual(seed, []);
    await seedPluginSourcesOnFirstBoot(store, seed, () => {});
    assert.deepEqual(await store.listPublic(), []);
    assert.deepEqual(await settings.get(SETTING_PLUGIN_SOURCE_LIST), []);
    // a later boot without the variable still does not seed the default
    await seedPluginSourcesOnFirstBoot(store, pluginSourceSeedFromEnv(undefined), () => {});
    assert.deepEqual(await store.listPublic(), []);
  });
});

describe('seedPluginSourcesOnFirstBoot · a failed seed', () => {
  it('leaves the list unwritten so the next boot retries', async () => {
    const { store } = freshStore();
    let fail = true;
    const flaky: PluginSourceConfigStore = {
      ...store,
      isInitialized: () => store.isInitialized(),
      markInitialized: () => store.markInitialized(),
      list: () => store.list(),
      listPublic: () => store.listPublic(),
      update: (n, p) => store.update(n, p),
      remove: (n) => store.remove(n),
      add: async (input) => {
        if (fail) throw new Error('vault unavailable');
        await store.add(input);
      },
    };
    const seed = [{ name: 'corp', url: 'https://corp.hub', token: 't' }];
    await seedPluginSourcesOnFirstBoot(flaky, seed, () => {});
    assert.equal(await store.isInitialized(), false);
    fail = false;
    await seedPluginSourcesOnFirstBoot(flaky, seed, () => {});
    assert.deepEqual(await store.listPublic(), [
      { name: 'corp', url: 'https://corp.hub', has_token: true },
    ]);
  });
});

describe('pluginSourceSeedFromEnv', () => {
  it('warns about the public first-boot default only for unusable input', () => {
    for (const raw of ['[{"token":"private",}]', '{}', '[null]', '[{"name":"x"}]']) {
      const logs: string[] = [];
      assert.equal(pluginSourceSeedFromEnv(raw, (line) => logs.push(line)), undefined);
      assert.match(logs.join(' '), /First boot.*public idaria Hub/);
      assert.doesNotMatch(logs.join(' '), /no remote source|private/);
    }
    for (const raw of [undefined, ' ', '[]', '[{}, {"name":"x","url":"https://x.example"}]']) {
      pluginSourceSeedFromEnv(raw, (line) => assert.doesNotMatch(line, /public idaria Hub/));
    }
  });

  it('unset, blank or unusable → undefined (default hub)', () => {
    assert.equal(pluginSourceSeedFromEnv(undefined), undefined);
    assert.equal(pluginSourceSeedFromEnv('  '), undefined);
    assert.equal(pluginSourceSeedFromEnv('not json', () => {}), undefined);
    assert.equal(pluginSourceSeedFromEnv('{}', () => {}), undefined);
    assert.equal(pluginSourceSeedFromEnv('[{"name":"x"}]', () => {}), undefined);
  });

  it("'[]' → [] (no source); a valid list → that list", () => {
    assert.deepEqual(pluginSourceSeedFromEnv('[]'), []);
    assert.deepEqual(
      pluginSourceSeedFromEnv('[{"name":"corp","url":"https://corp.hub"}]'),
      [{ name: 'corp', url: 'https://corp.hub' }],
    );
  });
});

// --- admin router ----------------------------------------------------------

describe('createAdminPluginSourcesRouter', () => {
  let server: Server;
  let baseUrl: string;
  let store: PluginSourceConfigStore;
  let client: PluginSourceClient;
  const audited: AuditEntryInput[] = [];

  before(async () => {
    const settings = new InMemoryPluginSourceSettings();
    const vault = new InMemorySecretVault();
    store = new VaultBackedPluginSourceConfigStore({ settings, vault });
    // No network: every source index answers 404, so GET reports a status.
    client = new PluginSourceClient({
      sources: [],
      log: () => {},
      fetchImpl: async () => new Response('nope', { status: 404 }),
    });

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, {
        uid: '11111111-2222-4333-8444-555555555555',
        email: 'admin@example.com',
      });
      next();
    });
    app.use(
      '/api/v1/admin/plugin-sources',
      createAdminPluginSourcesRouter({
        store,
        client,
        audit: { record: async (e) => void audited.push(e) },
      }),
    );
    server = await listenLoopback(app);
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/api/v1/admin/plugin-sources`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(async () => {
    // reset between cases
    for (const r of await store.listPublic()) await store.remove(r.name);
    client.setSources([]);
    audited.length = 0;
  });

  const post = (body: unknown) =>
    fetch(baseUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('POST adds and refreshes the live client; GET never leaks the token', async () => {
    const res = await post({ name: 'pub', url: 'https://hub.test', token: 'sek' });
    assert.equal(res.status, 201);
    // live client picked up the change (no restart)
    assert.deepEqual(client.sourceNames(), ['pub']);

    const list = (await (await fetch(baseUrl)).json()) as {
      sources: Array<Record<string, unknown>>;
    };
    assert.equal(list.sources.length, 1);
    const { status, ...row } = list.sources[0]!;
    assert.deepEqual(row, { name: 'pub', url: 'https://hub.test', has_token: true });
    // #1482 — the last fetch outcome rides along with the row.
    assert.equal((status as { ok: boolean }).ok, false);
    assert.equal((status as { error: { code: string } }).error.code, 'plugin_source.index_http');
    assert.ok(!JSON.stringify(list).includes('sek'), 'token must never be returned');
  });

  // #1487 — every mutation leaves an admin_audit row, never with the token.
  it('POST, PATCH and DELETE each write an audit row without the token', async () => {
    await post({ name: 'probe', url: 'https://hub.test', token: 'sek' });
    await fetch(`${baseUrl}/probe`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://hub.test/v2' }),
    });
    await fetch(`${baseUrl}/probe`, { method: 'DELETE' });

    const actor = {
      id: '11111111-2222-4333-8444-555555555555',
      email: 'admin@example.com',
    };
    assert.deepEqual(audited, [
      {
        actor,
        action: 'plugin_source.create',
        target: 'plugin_source:probe',
        after: { url: 'https://hub.test', has_token: true },
      },
      {
        actor,
        action: 'plugin_source.update',
        target: 'plugin_source:probe',
        before: { url: 'https://hub.test', has_token: true },
        after: { url: 'https://hub.test/v2', has_token: true },
      },
      {
        actor,
        action: 'plugin_source.delete',
        target: 'plugin_source:probe',
        before: { url: 'https://hub.test/v2', has_token: true },
      },
    ]);
    assert.ok(!JSON.stringify(audited).includes('sek'), 'token must never be audited');
  });

  it('ADR 0482: a failing audit write answers 500 and leaves the list, the token and the client as they were', async () => {
    let stored: unknown = null;
    const settings = {
      get: async <T,>(): Promise<T | null> => (stored === null ? null : (JSON.parse(JSON.stringify(stored)) as T)),
      set: async (_key: string, value: unknown): Promise<void> => {
        stored = JSON.parse(JSON.stringify(value));
      },
    };
    const vault = new InMemorySecretVault();
    const own = new VaultBackedPluginSourceConfigStore({
      settings,
      vault,
      transaction: inMemoryTransaction(() => {
        const was = stored;
        return () => {
          stored = was;
        };
      }),
    });
    await own.add({ name: 'kept', url: 'https://kept.test' });
    const ownClient = new PluginSourceClient({ sources: [], log: () => {} });
    const app = express();
    app.use(express.json());
    app.use(
      '/r',
      createAdminPluginSourcesRouter({
        store: own,
        client: ownClient,
        audit: {
          record: async () => {
            throw new Error('audit db down');
          },
        },
      }),
    );
    const srv = await listenLoopback(app);
    const errors = console.error;
    console.error = () => {};
    try {
      const base = `http://127.0.0.1:${String((srv.address() as AddressInfo).port)}/r`;
      const res = await fetch(base, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'x', url: 'https://x.test', token: 'sek' }),
      });
      assert.equal(res.status, 500);
      assert.deepEqual((await own.listPublic()).map((r) => r.name), ['kept']);
      assert.equal(await vault.get(PLUGIN_SOURCE_VAULT_OWNER, 'x'), undefined, 'the token written before the step is gone');
      assert.equal((await fetch(`${base}/kept`, { method: 'DELETE' })).status, 500);
      assert.deepEqual((await own.listPublic()).map((r) => r.name), ['kept']);
      assert.deepEqual(ownClient.sourceNames(), [], 'the live client was not reloaded');
    } finally {
      console.error = errors;
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('without a database, a failing audit write does not fail the change', async () => {
    const settings = new InMemoryPluginSourceSettings();
    const vault = new InMemorySecretVault();
    const own = new VaultBackedPluginSourceConfigStore({ settings, vault });
    const app = express();
    app.use(express.json());
    app.use(
      '/r',
      createAdminPluginSourcesRouter({
        store: own,
        client: new PluginSourceClient({ sources: [], log: () => {} }),
        audit: {
          record: async () => {
            throw new Error('audit db down');
          },
        },
      }),
    );
    const srv = await listenLoopback(app);
    const errors = console.error;
    console.error = () => {};
    try {
      const res = await fetch(
        `http://127.0.0.1:${String((srv.address() as AddressInfo).port)}/r`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'x', url: 'https://x.test' }),
        },
      );
      assert.equal(res.status, 201);
      assert.equal((await own.listPublic()).length, 1);
    } finally {
      console.error = errors;
      await new Promise<void>((r) => srv.close(() => r()));
    }
  });

  it('a refused mutation writes no audit row', async () => {
    assert.equal((await post({ name: 'x' })).status, 400);
    assert.equal((await fetch(`${baseUrl}/ghost`, { method: 'DELETE' })).status, 404);
    assert.deepEqual(audited, []);
  });

  it('POST 400 on missing fields, 409 on duplicate', async () => {
    assert.equal((await post({ name: 'x' })).status, 400);
    assert.equal((await post({ name: 'x', url: 'https://x.test' })).status, 201);
    assert.equal((await post({ name: 'x', url: 'https://y.test' })).status, 409);
  });

  it('PATCH updates url, 404 unknown, 400 empty', async () => {
    await post({ name: 'r', url: 'https://a.test' });
    const ok = await fetch(`${baseUrl}/r`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://b.test' }),
    });
    assert.equal(ok.status, 200);
    assert.equal((await store.listPublic())[0]!.url, 'https://b.test');

    const empty = await fetch(`${baseUrl}/r`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    });
    assert.equal(empty.status, 400);

    const ghost = await fetch(`${baseUrl}/ghost`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://z.test' }),
    });
    assert.equal(ghost.status, 404);
  });

  it('DELETE removes and refreshes the client; 404 unknown', async () => {
    await post({ name: 'r', url: 'https://a.test' });
    assert.deepEqual(client.sourceNames(), ['r']);
    const del = await fetch(`${baseUrl}/r`, { method: 'DELETE' });
    assert.equal(del.status, 200);
    assert.deepEqual(client.sourceNames(), []);
    assert.equal((await fetch(`${baseUrl}/ghost`, { method: 'DELETE' })).status, 404);
  });
});
