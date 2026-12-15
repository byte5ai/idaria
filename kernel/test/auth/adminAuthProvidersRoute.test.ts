import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

import express from 'express';

import { AdminAuditLog, type AuditEntry } from '../../src/auth/adminAuditLog.js';
import {
  PlatformSettingsStore,
  SETTING_AUTH_ACTIVE_PROVIDERS,
} from '../../src/auth/platformSettings.js';
import {
  ProviderCatalog,
  ProviderRegistry,
} from '../../src/auth/providerRegistry.js';
import { createPasswordPolicy } from '../../src/auth/passwordPolicy.js';
import type { AuthProvider } from '../../src/auth/providers/AuthProvider.js';
import { CommitOutcomeUnknownError, type RunInTransaction } from '../../src/platform/transaction.js';
import { createAdminAuthRouter } from '../../src/routes/adminAuth.js';
import { inMemoryTransaction } from '../_helpers/inMemoryTransaction.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';
import { signedInAs, signIn, TEST_ADMIN } from '../_helpers/requestIdentity.js';

/**
 * Provider-toggle integration test. Stubs the platform-settings KV +
 * audit log with in-memory equivalents and drives the router via real
 * Express + fetch. Asserts the D1=C "Hybrid Whitelist+Vault" semantics:
 *   - admin can enable / disable inside the catalog (= env-var whitelist)
 *   - admin cannot enable a provider that's not in the catalog
 *   - admin cannot disable the provider their own session was minted by
 *   - admin cannot disable the last active provider (would lock the door)
 */

const fakeLocal: AuthProvider = {
  id: 'local',
  displayName: 'Email & Password',
  kind: 'password',
  async verify() {
    return { outcome: 'error', code: 'invalid_credentials', message: 'stub' };
  },
};
const fakeEntra: AuthProvider = {
  id: 'entra',
  displayName: 'Microsoft / Entra ID',
  kind: 'oidc',
  async beginLogin() {
    return { redirectUrl: 'https://example.com', pendingState: '{}' };
  },
  async handleCallback() {
    return { outcome: 'error', code: 'callback_invalid', message: 'stub' };
  },
};

class InMemorySettings {
  store = new Map<string, unknown>();
  async get<T>(k: string): Promise<T | null> {
    if (this.unreadable) throw new Error('platform_settings unreachable');
    return (this.store.get(k) as T | undefined) ?? null;
  }
  /** Make reads fail, as a database that cannot be reached would. */
  unreadable = false;
  async getForUpdate<T>(k: string): Promise<T | null> {
    if (this.unreadable) throw new Error('platform_settings unreachable');
    return (this.store.get(k) as T | undefined) ?? null;
  }
  async set(k: string, v: unknown): Promise<void> {
    this.store.set(k, v);
  }
  async delete(k: string): Promise<void> {
    this.store.delete(k);
  }
}

class InMemoryAuditLog {
  entries: AuditEntry[] = [];
  /** ADR 0482 — make the next write fail, as a failed INSERT would. */
  failNext = false;
  async record(input: {
    actor: { id?: string; email?: string };
    action: string;
    target: string;
    before?: unknown;
    after?: unknown;
  }): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('admin_audit insert blocked');
    }
    this.entries.push({
      id: `audit-${this.entries.length + 1}`,
      actorId: input.actor.id ?? null,
      actorEmail: input.actor.email ?? null,
      action: input.action,
      target: input.target,
      before: input.before ?? null,
      after: input.after ?? null,
      createdAt: new Date(),
    });
  }
}

interface ForgedSession {
  sub: string;
  email: string;
  display_name: string;
  role: 'admin';
  provider: string;
}

describe('/api/v1/admin/auth/providers router', () => {
  let server: import('node:http').Server;
  let baseUrl: string;
  let registry: ProviderRegistry;
  let catalog: ProviderCatalog;
  let settings: InMemorySettings;
  let audit: InMemoryAuditLog;
  let session: ForgedSession;
  /** Rolls the settings and the audit rows back when a step throws (ADR 0482). */
  let transaction: RunInTransaction;

  before(async () => {
    catalog = new ProviderCatalog();
    catalog.add(fakeLocal);
    catalog.add(fakeEntra);
    registry = new ProviderRegistry();
    registry.replaceActive([fakeLocal, fakeEntra]);
    settings = new InMemorySettings();
    audit = new InMemoryAuditLog();
    transaction = inMemoryTransaction(() => {
      const stored = new Map(settings.store);
      const rows = audit.entries.length;
      return () => {
        settings.store = stored;
        audit.entries.length = rows;
      };
    });
    session = {
      sub: 'admin@example.com',
      email: 'admin@example.com',
      display_name: 'Admin',
      role: 'admin',
      // Authenticated via local — disabling 'local' must 409.
      provider: 'local',
    };

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, session);
      next();
    });
    app.use(
      '/api/v1/admin/auth',
      createAdminAuthRouter({
        registry,
        catalog,
        settings: settings as unknown as PlatformSettingsStore,
        audit: audit as unknown as AdminAuditLog,
        transaction,
      }),
    );
    server = await listenLoopback(app);
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${String(addr.port)}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('GET /password-policy describes the active policy (ADR 0396)', async () => {
    // No policy is wired in this harness: the router falls back to strict.
    const res = await fetch(`${baseUrl}/api/v1/admin/auth/password-policy`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      password_policy: {
        mode: 'strict',
        mode_source: 'node_env',
        min_length: 15,
        max_length: 1024,
        common_passwords: 1197,
      },
    });
  });

  it('GET /password-policy says when the instance runs relaxed, and why', async () => {
    const app = express();
    app.use(
      '/api/v1/admin/auth',
      createAdminAuthRouter({
        registry,
        catalog,
        settings: settings as unknown as PlatformSettingsStore,
        audit: audit as unknown as AdminAuditLog,
        transaction: inMemoryTransaction(),
        passwordPolicy: createPasswordPolicy({ mode: 'relaxed', modeSource: 'setting' }),
      }),
    );
    const relaxed = await listenLoopback(app);
    try {
      const port = (relaxed.address() as AddressInfo).port;
      const res = await fetch(`http://127.0.0.1:${String(port)}/api/v1/admin/auth/password-policy`);
      assert.deepEqual(await res.json(), {
        password_policy: {
          mode: 'relaxed',
          mode_source: 'setting',
          min_length: 8,
          max_length: 1024,
          common_passwords: 0,
        },
      });
    } finally {
      await new Promise<void>((resolve) => relaxed.close(() => resolve()));
    }
  });

  it('GET /providers returns catalog with active flags', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/auth/providers`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      providers: Array<{ id: string; configured: boolean; active: boolean }>;
    };
    assert.equal(body.providers.length, 2);
    const ids = body.providers.map((p) => p.id).sort();
    assert.deepEqual(ids, ['entra', 'local']);
    assert.equal(body.providers.every((p) => p.configured), true);
    assert.equal(body.providers.every((p) => p.active), true);
  });

  it('POST /providers/entra/disable removes entra + persists + audits', async () => {
    const before = audit.entries.length;
    const res = await fetch(
      `${baseUrl}/api/v1/admin/auth/providers/entra/disable`,
      { method: 'POST' },
    );
    assert.equal(res.status, 200);
    assert.equal(registry.has('entra'), false);
    assert.equal(registry.has('local'), true);
    assert.deepEqual(
      settings.store.get(SETTING_AUTH_ACTIVE_PROVIDERS),
      ['local'],
    );
    assert.equal(audit.entries.length, before + 1);
    assert.equal(audit.entries.at(-1)?.action, 'auth.provider_disable');
  });

  it('POST /providers/entra/enable re-adds entra + persists', async () => {
    const res = await fetch(
      `${baseUrl}/api/v1/admin/auth/providers/entra/enable`,
      { method: 'POST' },
    );
    assert.equal(res.status, 200);
    assert.equal(registry.has('entra'), true);
    assert.deepEqual(
      (settings.store.get(SETTING_AUTH_ACTIVE_PROVIDERS) as string[]).sort(),
      ['entra', 'local'],
    );
  });

  // ── ADR 0482 — the stored set, its audit row and the registry move together ──
  it('POST /providers/entra/disable changes nothing when the audit row cannot be written (#2998)', async () => {
    const stored = settings.store.get(SETTING_AUTH_ACTIVE_PROVIDERS);
    const rows = audit.entries.length;
    audit.failNext = true;
    const res = await fetch(`${baseUrl}/api/v1/admin/auth/providers/entra/disable`, { method: 'POST' });
    assert.equal(res.status, 500);
    assert.equal(registry.has('entra'), true, 'the provider stays active');
    assert.deepEqual(settings.store.get(SETTING_AUTH_ACTIVE_PROVIDERS), stored, 'the stored set rolled back');
    assert.equal(audit.entries.length, rows);
  });

  it('POST /providers/entra/enable changes nothing when the audit row cannot be written (#2998)', async () => {
    registry.unregister('entra');
    settings.store.set(SETTING_AUTH_ACTIVE_PROVIDERS, ['local']);
    const rows = audit.entries.length;
    audit.failNext = true;
    const res = await fetch(`${baseUrl}/api/v1/admin/auth/providers/entra/enable`, { method: 'POST' });
    assert.equal(res.status, 500);
    assert.equal(registry.has('entra'), false, 'the provider stays inactive');
    assert.deepEqual(settings.store.get(SETTING_AUTH_ACTIVE_PROVIDERS), ['local']);
    assert.equal(audit.entries.length, rows);
    // The retry an admin would make succeeds, with one row.
    const retry = await fetch(`${baseUrl}/api/v1/admin/auth/providers/entra/enable`, { method: 'POST' });
    assert.equal(retry.status, 200);
    assert.equal(registry.has('entra'), true);
    assert.equal(audit.entries.length, rows + 1);
  });

  it('POST /providers/google/enable refuses with 409 not_in_whitelist', async () => {
    const res = await fetch(
      `${baseUrl}/api/v1/admin/auth/providers/google/enable`,
      { method: 'POST' },
    );
    assert.equal(res.status, 409);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'admin_auth.not_in_whitelist');
  });

  it('POST /providers/local/disable refuses with 409 self_lockout (session minted via local)', async () => {
    const res = await fetch(
      `${baseUrl}/api/v1/admin/auth/providers/local/disable`,
      { method: 'POST' },
    );
    assert.equal(res.status, 409);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'admin_auth.self_lockout');
  });

  it('POST /providers/last/disable refuses with 409 last_active_provider', async () => {
    // Set up a one-active-provider scenario by switching session away from
    // local + disabling entra first.
    session = { ...session, provider: 'entra' };
    registry.unregister('entra');
    settings.store.set(SETTING_AUTH_ACTIVE_PROVIDERS, ['local']);
    // Now only 'local' is active. The session is on 'entra' (not the
    // active one), so self_lockout doesn't trigger; last_active does.
    const res = await fetch(
      `${baseUrl}/api/v1/admin/auth/providers/local/disable`,
      { method: 'POST' },
    );
    assert.equal(res.status, 409);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'admin_auth.last_active_provider');
  });
});

describe('/api/v1/admin/auth/providers: a provider allowed but not configured', () => {
  const missing = ['MICROSOFT_APP_ID', 'MICROSOFT_APP_PASSWORD', 'MICROSOFT_APP_TENANT_ID'];
  let server: import('node:http').Server;
  let baseUrl: string;
  let registry: ProviderRegistry;
  let settings: InMemorySettings;
  let audit: InMemoryAuditLog;

  before(async () => {
    const catalog = new ProviderCatalog();
    catalog.add(fakeLocal);
    catalog.addUnconfigured({
      id: 'entra',
      displayName: 'Microsoft / Entra ID',
      kind: 'oidc',
      missingSettings: missing,
    });
    registry = new ProviderRegistry();
    registry.replaceActive([fakeLocal]);
    settings = new InMemorySettings();
    audit = new InMemoryAuditLog();
    const app = express();
    app.use(signedInAs({ ...TEST_ADMIN, provider: 'local' }));
    app.use(
      '/api/v1/admin/auth',
      createAdminAuthRouter({
        registry,
        catalog,
        settings: settings as unknown as PlatformSettingsStore,
        audit: audit as unknown as AdminAuditLog,
        transaction: inMemoryTransaction(),
      }),
    );
    server = await listenLoopback(app);
    baseUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });

  after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('GET /providers lists it as not configured, with the settings it lacks', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/auth/providers`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      providers: [
        { id: 'local', display_name: 'Email & Password', kind: 'password', configured: true, active: true },
        {
          id: 'entra',
          display_name: 'Microsoft / Entra ID',
          kind: 'oidc',
          configured: false,
          missing_settings: missing,
          active: false,
        },
      ],
    });
  });

  it('POST /providers/entra/enable refuses with 409 not_configured and names the missing settings', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/auth/providers/entra/enable`, { method: 'POST' });
    assert.equal(res.status, 409);
    const body = (await res.json()) as { code: string; message: string; missing_settings: string[] };
    assert.equal(body.code, 'admin_auth.not_configured');
    assert.deepEqual(body.missing_settings, missing);
    for (const name of missing) assert.ok(body.message.includes(name), name);
    assert.equal(registry.has('entra'), false);
    assert.equal(settings.store.size, 0);
    assert.equal(audit.entries.length, 0);
  });

  it('POST /providers/google/enable still refuses with 409 not_in_whitelist', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/auth/providers/google/enable`, { method: 'POST' });
    assert.equal(res.status, 409);
    assert.equal(((await res.json()) as { code: string }).code, 'admin_auth.not_in_whitelist');
  });

  it('POST /providers/entra/disable answers 404 unknown_provider', async () => {
    const res = await fetch(`${baseUrl}/api/v1/admin/auth/providers/entra/disable`, { method: 'POST' });
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as { code: string }).code, 'admin_auth.unknown_provider');
  });
});

describe('/api/v1/admin/auth/providers: overlapping toggles', () => {
  /** Two administrators, each signed in through one provider, each disabling the other's. */
  async function startTwoProviderInstance(): Promise<{
    baseUrl: string;
    registry: ProviderRegistry;
    settings: InMemorySettings;
    audit: InMemoryAuditLog;
    releaseAudit: () => void;
    close: () => Promise<void>;
  }> {
    const catalog = new ProviderCatalog();
    catalog.add(fakeLocal);
    catalog.add(fakeEntra);
    const registry = new ProviderRegistry();
    registry.replaceActive([fakeLocal, fakeEntra]);
    const settings = new InMemorySettings();
    const audit = new InMemoryAuditLog();
    let releaseAudit: () => void = () => undefined;
    const auditMayWrite = new Promise<void>((resolve) => {
      releaseAudit = resolve;
    });
    const heldAudit = {
      record: async (input: Parameters<InMemoryAuditLog['record']>[0]): Promise<void> => {
        await auditMayWrite;
        await audit.record(input);
      },
    };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      const provider = req.header('x-signed-in-through') ?? 'local';
      signIn(req, {
        sub: `${provider}@example.com`,
        email: `${provider}@example.com`,
        display_name: provider,
        role: 'admin',
        provider,
      });
      next();
    });
    app.use(
      '/api/v1/admin/auth',
      createAdminAuthRouter({
        registry,
        catalog,
        settings: settings as unknown as PlatformSettingsStore,
        audit: heldAudit as unknown as AdminAuditLog,
        transaction: inMemoryTransaction(),
      }),
    );
    const server = await listenLoopback(app);
    const port = (server.address() as AddressInfo).port;
    return {
      baseUrl: `http://127.0.0.1:${String(port)}`,
      registry,
      settings,
      audit,
      releaseAudit,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  it('two administrators disabling each other\'s provider leave one active, and the stored set matches', async () => {
    const instance = await startTwoProviderInstance();
    try {
      const disable = (target: string, through: string): Promise<Response> =>
        fetch(`${instance.baseUrl}/api/v1/admin/auth/providers/${target}/disable`, {
          method: 'POST',
          headers: { 'x-signed-in-through': through },
        });
      const both = Promise.all([disable('entra', 'local'), disable('local', 'entra')]);
      // Both requests are past their checks and wait on the audit write.
      await new Promise((resolve) => setTimeout(resolve, 50));
      instance.releaseAudit();
      const statuses = (await both).map((res) => res.status).sort();
      assert.deepEqual(statuses, [200, 409]);
      const live = instance.registry.list().map((p) => p.id);
      assert.equal(live.length, 1, 'one provider stays active');
      assert.deepEqual(instance.settings.store.get(SETTING_AUTH_ACTIVE_PROVIDERS), live);
      assert.equal(instance.audit.entries.length, 1);
    } finally {
      await instance.close();
    }
  });
});

describe('/api/v1/admin/auth/providers: a commit whose outcome is unknown', () => {
  const fakeSaml: AuthProvider = { ...fakeEntra, id: 'saml', displayName: 'SAML' };

  /** Three whitelisted providers, two active; the next commit can be made to lose its answer. */
  async function startInstance(): Promise<{
    baseUrl: string;
    registry: ProviderRegistry;
    settings: InMemorySettings;
    audit: InMemoryAuditLog;
    loseNextCommitAnswer: () => void;
    /** The next step neither commits nor ends until the returned function commits it. */
    leaveNextCommitOpen: () => () => void;
    close: () => Promise<void>;
  }> {
    const catalog = new ProviderCatalog();
    for (const provider of [fakeLocal, fakeEntra, fakeSaml]) catalog.add(provider);
    const registry = new ProviderRegistry();
    registry.replaceActive([fakeLocal, fakeEntra]);
    const settings = new InMemorySettings();
    settings.store.set(SETTING_AUTH_ACTIVE_PROVIDERS, ['local', 'entra']);
    const audit = new InMemoryAuditLog();
    const committing = inMemoryTransaction();
    let loseAnswer = false;
    let openCommit: { ended: boolean; commit: () => void } | undefined;
    // The rows are written, the answer to COMMIT never arrives.
    const transaction: RunInTransaction = async (work) => {
      if (openCommit && !openCommit.ended) {
        const open = openCommit;
        const before = new Map(settings.store);
        await committing(work);
        const after = new Map(settings.store);
        const put = (rows: Map<string, unknown>): void => {
          settings.store.clear();
          for (const [k, v] of rows) settings.store.set(k, v as never);
        };
        put(before);
        open.commit = () => {
          put(after);
          open.ended = true;
        };
        throw new CommitOutcomeUnknownError(new Error('connection lost'), async () => open.ended);
      }
      const result = await committing(work);
      if (loseAnswer) {
        loseAnswer = false;
        throw new CommitOutcomeUnknownError(new Error('connection lost'));
      }
      return result;
    };
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      signIn(req, {
        sub: 'admin@example.com',
        email: 'admin@example.com',
        display_name: 'Admin',
        role: 'admin',
        provider: 'local',
      });
      next();
    });
    app.use(
      '/api/v1/admin/auth',
      createAdminAuthRouter({
        registry,
        catalog,
        settings: settings as unknown as PlatformSettingsStore,
        audit: audit as unknown as AdminAuditLog,
        transaction,
      }),
    );
    const server = await listenLoopback(app);
    const port = (server.address() as AddressInfo).port;
    return {
      baseUrl: `http://127.0.0.1:${String(port)}`,
      registry,
      settings,
      audit,
      loseNextCommitAnswer: () => {
        loseAnswer = true;
      },
      leaveNextCommitOpen: () => {
        const open = { ended: false, commit: (): void => undefined };
        openCommit = open;
        return () => open.commit();
      },
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  const post = (baseUrl: string, path: string): Promise<Response> =>
    fetch(`${baseUrl}/api/v1/admin/auth/providers/${path}`, { method: 'POST' });

  it('brings the registry to the stored set when the disable did commit', async () => {
    const instance = await startInstance();
    try {
      instance.loseNextCommitAnswer();
      const res = await post(instance.baseUrl, 'entra/disable');
      assert.equal(res.status, 503);
      assert.equal(((await res.json()) as { code: string }).code, 'admin_auth.outcome_unknown');
      assert.deepEqual(instance.settings.store.get(SETTING_AUTH_ACTIVE_PROVIDERS), ['local']);
      assert.equal(instance.registry.has('entra'), false, 'the registry follows the stored set');
    } finally {
      await instance.close();
    }
  });

  it('a later enable of another provider does not put the disabled one back', async () => {
    const instance = await startInstance();
    try {
      // The stored set cannot be re-read either: the registry keeps the stale entra.
      instance.loseNextCommitAnswer();
      instance.settings.get = async () => {
        throw new Error('platform_settings unreachable');
      };
      assert.equal((await post(instance.baseUrl, 'entra/disable')).status, 503);
      assert.equal(instance.registry.has('entra'), true);

      const res = await post(instance.baseUrl, 'saml/enable');
      assert.equal(res.status, 200);
      assert.deepEqual(instance.settings.store.get(SETTING_AUTH_ACTIVE_PROVIDERS), ['local', 'saml']);
      assert.deepEqual(instance.registry.list().map((p) => p.id), ['local', 'saml']);
      assert.deepEqual(
        instance.audit.entries.map((entry) => `${entry.action} ${entry.target}`),
        ['auth.provider_disable provider:entra', 'auth.provider_enable provider:saml'],
      );
    } finally {
      await instance.close();
    }
  });

  it('a toggle waits out an earlier one that may still commit, also where the setting has no row', async () => {
    const instance = await startInstance();
    try {
      instance.settings.store.clear();
      const commit = instance.leaveNextCommitOpen();
      assert.equal((await post(instance.baseUrl, 'entra/disable')).status, 503);

      const refused = await post(instance.baseUrl, 'saml/disable');
      assert.equal(refused.status, 503);
      assert.equal(((await refused.json()) as { code: string }).code, 'admin_auth.provider_set_unverified');
      assert.equal(instance.settings.store.size, 0, 'nothing was derived from the set before the open commit');

      commit();
      const stored = instance.settings.store.get(SETTING_AUTH_ACTIVE_PROVIDERS) as string[];
      assert.ok(!stored.includes('entra'));
      const after = await post(instance.baseUrl, 'saml/disable');
      assert.equal(after.status, 200);
      assert.deepEqual(instance.settings.store.get(SETTING_AUTH_ACTIVE_PROVIDERS), stored.filter((id) => id !== 'saml'));
      assert.equal(instance.registry.has('entra'), false);
    } finally {
      await instance.close();
    }
  });

  it('refuses the next toggle while the stored set cannot be read, then recovers', async () => {
    const instance = await startInstance();
    try {
      instance.loseNextCommitAnswer();
      const disabling = post(instance.baseUrl, 'entra/disable');
      // The step reads the set, then the database goes away before the re-read.
      const record = instance.audit.record.bind(instance.audit);
      instance.audit.record = async (input) => {
        await record(input);
        instance.settings.unreadable = true;
      };
      assert.equal((await disabling).status, 503);
      instance.audit.record = record;
      const rows = instance.audit.entries.length;

      const refused = await post(instance.baseUrl, 'saml/enable');
      assert.equal(refused.status, 503);
      assert.equal(((await refused.json()) as { code: string }).code, 'admin_auth.provider_set_unverified');
      assert.deepEqual(instance.settings.store.get(SETTING_AUTH_ACTIVE_PROVIDERS), ['local']);
      assert.equal(instance.audit.entries.length, rows);

      instance.settings.unreadable = false;
      const listed = await fetch(`${instance.baseUrl}/api/v1/admin/auth/providers`);
      const body = (await listed.json()) as { providers: Array<{ id: string; active: boolean }> };
      assert.deepEqual(body.providers.filter((p) => p.active).map((p) => p.id), ['local']);
    } finally {
      await instance.close();
    }
  });
});
