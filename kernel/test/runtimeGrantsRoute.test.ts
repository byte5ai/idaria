import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

import express from 'express';
import type { McpServerRow, PluginMcpGrantRow } from '@idaria/orchestrator';
import type { Express, Request, Response, NextFunction } from 'express';

/**
 * `Response` in this file is EXPRESS's response object — the express type
 * import above wins over the global. Naming fetch's separately keeps the two
 * apart; without it every `await res.json()` below typechecks against the wrong
 * object and the assertions are worth nothing.
 */
type FetchResponse = Awaited<ReturnType<typeof fetch>>;

import { SqlPermissionError } from '@idaria/plugin-api';

import { createRuntimeRouter } from '../src/routes/runtime.js';
import { InstallService } from '../src/plugins/installService.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import type {
  PluginCatalog,
  PluginCatalogEntry,
} from '../src/plugins/manifestLoader.js';
import { createSqlGate } from '../src/platform/pluginSqlGrants.js';
import type { PluginSqlGrantRow, PluginSqlGrantStore } from '../src/platform/pluginSqlGrantStore.js';
import { LedgerAlreadyOwnedError } from '../src/platform/pluginSqlGrantStore.js';
import { CHANGE_FAILED_TEXT } from '../src/routes/internalErrorAnswer.js';
import { createLazyPublicPathGrantStore } from '../src/platform/publicPathGrantStore.js';
import { createServiceRegistryBackedSqlGrantStore } from '../src/platform/pluginSqlGrantStore.js';
import type { PublicPathGrantRow, PublicPathGrantStore } from '../src/platform/publicPathGrantStore.js';
import type { PluginKernelCapabilityGrantStore } from '../src/platform/pluginKernelCapabilityGrantStore.js';
import type { SecretVault } from '../src/secrets/vault.js';
import type { AuditEntryInput } from '../src/auth/adminAuditLog.js';
import { signIn } from './_helpers/requestIdentity.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { CommitOutcomeUnknownError, type RunInTransaction } from '../src/platform/transaction.js';
import type { PluginMcpToolGrantStore } from '../src/plugins/pluginMcpToolGrants.js';

/**
 * Epic #470 C16 (issue #817) — the administrator consent surface for the two grants
 * a plugin can ask for.
 *
 * These tests exercise the loop an administrator actually walks: the manifest asks,
 * the administrator answers through ONE route, the plugin is re-activated in-process,
 * and the answer that comes back is the state the plugin is really in — not the
 * state the route hoped for. That last clause is the whole point of the issue:
 * before C16 the only way to say yes to `permissions.sql` was an `INSERT` plus a
 * restart, and `pluginSqlGrants.ts` said so twice in its own source.
 *
 * The `reactivate` wired into the harness is the REAL `InstallService.reactivate`
 * over a hook that fails exactly the way a real plugin fails when the grant is
 * missing. A stub that flipped a status field would let every assertion below
 * pass over a consent surface that never worked.
 */

const PLUGIN = '@test/grants';
const LEDGER = 'plg_test_grants_migrations';
const P_ONE = '/api/plugins/test-grants/hook';
const P_TWO = '/api/plugins/test-grants/callback';
const ADMIN = 'admin@example.com';
const ADMIN_UID = '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087';

// ── in-memory stores ───────────────────────────────────────────────────────
//
// Faithful to the real ones on the two properties these tests turn on: the SQL
// store enforces `UNIQUE (ledger)` across plugins, and both are keyed the way
// their tables are.

interface SqlStoreState {
  rows: Map<string, PluginSqlGrantRow>;
  failGrant?: Error;
}

function makeSqlStore(state: SqlStoreState): PluginSqlGrantStore {
  return {
    get: (pluginId) => Promise.resolve(state.rows.get(pluginId)),
    listAll: () => Promise.resolve([...state.rows.values()]),
    grant: (pluginId, ledger, grantedBy) => {
      if (state.failGrant) return Promise.reject(state.failGrant);
      for (const [otherId, row] of state.rows) {
        if (otherId !== pluginId && row.ledger === ledger) {
          return Promise.reject(new LedgerAlreadyOwnedError(ledger));
        }
      }
      state.rows.set(pluginId, {
        pluginId,
        ledger,
        grantedBy,
        grantedAt: new Date(),
      });
      return Promise.resolve();
    },
    revoke: (pluginId) => Promise.resolve(state.rows.delete(pluginId)),
  };
}

interface PathStoreState {
  rows: Map<string, PublicPathGrantRow>;
  /** idaria-admin#51 — the list read rejects, as a database that is down would. */
  failList?: Error;
}

function pathKey(pluginId: string, prefix: string): string {
  return `${pluginId}::${prefix}`;
}

interface CapStoreState {
  /** `${pluginId}::${capability}` → granted_by */
  rows: Map<string, string>;
  failRevoke?: Error;
}

function makeCapStore(state: CapStoreState): PluginKernelCapabilityGrantStore {
  const ofPlugin = (pluginId: string): string[] =>
    [...state.rows.keys()]
      .filter((key) => key.startsWith(`${pluginId}::`))
      .map((key) => key.slice(pluginId.length + 2));
  return {
    listForPlugin: (pluginId) => Promise.resolve(new Set(ofPlugin(pluginId))),
    grant: (pluginId, capability, grantedBy) => {
      state.rows.set(`${pluginId}::${capability}`, grantedBy);
      return Promise.resolve();
    },
    revoke: (pluginId, capability) => Promise.resolve(state.rows.delete(`${pluginId}::${capability}`)),
    revokeAllForPlugin: (pluginId) => {
      const mine = ofPlugin(pluginId);
      for (const capability of mine) state.rows.delete(`${pluginId}::${capability}`);
      return Promise.resolve(mine.length);
    },
    revokeAllExcept: (pluginId, keep) => {
      if (state.failRevoke) return Promise.reject(state.failRevoke);
      const removed = ofPlugin(pluginId).filter((c) => !keep.includes(c));
      for (const capability of removed) state.rows.delete(`${pluginId}::${capability}`);
      return Promise.resolve(removed.sort());
    },
  };
}

function makePathStore(state: PathStoreState): PublicPathGrantStore {
  return {
    listForPlugin: (pluginId) =>
      state.failList ? Promise.reject(state.failList) : Promise.resolve(
        new Set(
          [...state.rows.values()]
            .filter((r) => r.pluginId === pluginId)
            .map((r) => r.pathPrefix),
        ),
      ),
    listAll: () => Promise.resolve([...state.rows.values()]),
    grant: (pluginId, pathPrefix, grantedBy) => {
      state.rows.set(pathKey(pluginId, pathPrefix), {
        pluginId,
        pathPrefix,
        grantedBy,
        grantedAt: new Date(),
      });
      return Promise.resolve();
    },
    revoke: (pluginId, pathPrefix) =>
      Promise.resolve(state.rows.delete(pathKey(pluginId, pathPrefix))),
    revokeAllForPlugin: (pluginId) => {
      let n = 0;
      for (const [key, row] of [...state.rows]) {
        if (row.pluginId !== pluginId) continue;
        state.rows.delete(key);
        n += 1;
      }
      return Promise.resolve(n);
    },
  };
}

// ── harness ────────────────────────────────────────────────────────────────

interface Harness {
  baseUrl: string;
  registry: InMemoryInstalledRegistry;
  installService: InstallService;
  sqlState: SqlStoreState;
  pathState: PathStoreState;
  capState: CapStoreState;
  /** How many times the activation hook ran — proves the route re-activated
   *  rather than merely writing a row and hoping. */
  activations: number;
  close(): Promise<void>;
}

function makeCatalog(opts: {
  declareSql: boolean;
  declarePaths: readonly string[];
  declareCaps?: readonly string[];
  declareMcp?: boolean;
}): PluginCatalog {
  const entry = {
    plugin: {
      id: PLUGIN,
      name: 'Grants Fixture',
      version: '0.1.0',
      optional_requires: ['someOptional@^1'],
      permissions_summary: {
        ...(opts.declareSql ? { sql: { ledger: LEDGER } } : {}),
        public_paths: [...opts.declarePaths],
        kernel_capabilities: [...(opts.declareCaps ?? [])],
        ...(opts.declareMcp ? { mcp: true } : {}),
      },
    },
    manifest: {},
    source_path: '<test>',
    source_kind: 'manifest-v1',
    // #794 — test fixtures are unprivileged: only the built-in package store
    // may assert 'bundled'.
    origin: 'installed',
  } as unknown as PluginCatalogEntry;
  return {
    get: (id: string): PluginCatalogEntry | undefined =>
      id === PLUGIN ? entry : undefined,
    list: () => [entry],
  } as unknown as PluginCatalog;
}

async function makeHarness(
  opts: {
    declareSql?: boolean;
    declarePaths?: readonly string[];
    grantedSql?: string;
    grantedPaths?: readonly string[];
    /** Whether the plugin's activation needs the SQL grant. Off for the
     *  public-path-only fixtures, so their state does not move for an
     *  unrelated reason. */
    activationNeedsSql?: boolean;
    pathStore?: PublicPathGrantStore;
    sqlStore?: PluginSqlGrantStore | null;
    /** ADR-0407 — declared and already granted kernel capabilities; `null`
     *  wires no capability store (no database). */
    declareCaps?: readonly string[];
    grantedCaps?: readonly string[];
    capStore?: null;
    /** #1347 — collects `plugin.grants_change` rows when given. */
    auditRows?: AuditEntryInput[];
    /** ADR 0482 — the audit write rejects; the step must roll back. */
    failAudit?: boolean;
    /** ADR 0482 — collects what the routing registry was told, per call. */
    registryCalls?: Array<readonly string[]>;
    logLines?: string[];
    /** #2043 — the kernel follow-up for state derived from grants. */
    onGrantsChanged?: (agentId: string) => Promise<void>;
    onGrantsWritten?: (agentId: string) => Promise<void>;
    /** #2522 — collects the plugin-sandbox teardowns the kernel asked for. */
    sandboxTeardowns?: Array<readonly [string, string]>;
    uninstalling?: (agentId: string) => boolean;
    /** ADR-0418 — the MCP tool-grant store the routes read. */
    mcpToolGrantStore?: PluginMcpToolGrantStore;
    /** The plugin declares `permissions.mcp`. */
    declareMcp?: boolean;
    /** Makes the step itself fail after its work ran, as a COMMIT whose
     *  outcome is unknown does. */
    /** The answer to COMMIT is lost; `open`: the transaction has not ended either. */
    failCommit?: boolean | 'open';
  } = {},
): Promise<Harness> {
  const declareSql = opts.declareSql ?? true;
  const declarePaths = opts.declarePaths ?? [P_ONE, P_TWO];

  const registry = new InMemoryInstalledRegistry();
  await registry.register({
    id: PLUGIN,
    installed_version: '0.1.0',
    installed_at: new Date().toISOString(),
    status: 'active',
    config: {},
  });

  const sqlState: SqlStoreState = { rows: new Map() };
  if (opts.grantedSql) {
    sqlState.rows.set(PLUGIN, {
      pluginId: PLUGIN,
      ledger: opts.grantedSql,
      grantedBy: 'someone-earlier@example.com',
      grantedAt: new Date(),
    });
  }
  const pathState: PathStoreState = { rows: new Map() };
  for (const prefix of opts.grantedPaths ?? []) {
    pathState.rows.set(pathKey(PLUGIN, prefix), {
      pluginId: PLUGIN,
      pathPrefix: prefix,
      grantedBy: 'someone-earlier@example.com',
      grantedAt: new Date(),
    });
  }

  const capState: CapStoreState = { rows: new Map() };
  for (const capability of opts.grantedCaps ?? []) {
    capState.rows.set(`${PLUGIN}::${capability}`, 'someone-earlier@example.com');
  }
  const kernelCapabilityGrantStore = opts.capStore === null ? undefined : makeCapStore(capState);
  const sqlStore =
    opts.sqlStore === null ? undefined : (opts.sqlStore ?? makeSqlStore(sqlState));
  const publicPathGrantStore = opts.pathStore ?? makePathStore(pathState);
  const catalog = makeCatalog({ declareSql, declarePaths, declareCaps: opts.declareCaps ?? [], declareMcp: opts.declareMcp === true });

  const harness: Partial<Harness> = { activations: 0 };
  const tearDownPluginSandbox = opts.sandboxTeardowns
    ? (pluginId: string, cause: string): Promise<void> => {
        opts.sandboxTeardowns?.push([pluginId, cause]);
        return Promise.resolve();
      }
    : undefined;

  const vault = {
    get: () => Promise.resolve(undefined),
    setMany: () => Promise.resolve(),
    purge: () => Promise.resolve(),
  } as unknown as SecretVault;

  const installService = new InstallService({
    catalog,
    registry,
    vault,
    publicPathGrantStore,
    ...(sqlStore ? { sqlGrantStore: sqlStore } : {}),
    ...(kernelCapabilityGrantStore ? { kernelCapabilityGrantStore } : {}),
    ...(tearDownPluginSandbox ? { tearDownPluginSandbox } : {}),
    onUninstall: () => Promise.resolve(),
    // THE PLUGIN ITSELF. It reaches for the database at activate exactly as a
    // real `permissions.sql` consumer does, and throws the real error type when
    // the administrator has not granted it.
    onInstalled: async (agentId) => {
      harness.activations = (harness.activations ?? 0) + 1;
      if (!(opts.activationNeedsSql ?? true)) return;
      const row = await sqlStore?.get(agentId);
      if (row?.ledger !== LEDGER) {
        throw new SqlPermissionError(agentId, 'graphPool', 'ungranted');
      }
    },
  });

  const app: Express = express();
  app.use(express.json());
  // The router is mounted behind `requireAuth` in production; the session is
  // what `granted_by` is read from, so the harness supplies one.
  app.use((req: Request, _res: Response, next: NextFunction) => {
    // Only `email` matters here — it is what `actorOf` reads. Cast rather than
    // fabricating a full SessionClaims: inventing the other four fields would
    // suggest the route reads them, and it must not.
    signIn(req, { email: ADMIN, uid: ADMIN_UID });
    next();
  });
  const stub = { names: () => [], counts: () => ({}) };
  app.use(
    '/api/v1/admin/runtime',
    createRuntimeRouter({
      installedRegistry: registry,
      // #1453 — required dependency; this suite does not exercise the verify
      // endpoint, so it answers "this plugin declares no probe".
      verifyConnection: async () => undefined,
      serviceRegistry: stub as never,
      turnHookRegistry: stub as never,
      backgroundJobRegistry: stub as never,
      chatAgentWrapRegistry: { labels: () => [], count: () => 0 } as never,
      promptContributionRegistry: { labels: () => [], count: () => 0 } as never,
      catalog,
      publicPathGrantStore,
      ...(sqlStore ? { sqlGrantStore: sqlStore } : {}),
      ...(kernelCapabilityGrantStore ? { kernelCapabilityGrantStore } : {}),
      ...(tearDownPluginSandbox ? { tearDownPluginSandbox } : {}),
      reactivate: async (agentId) => {
        await installService.reactivate(agentId);
      },
      ...(opts.auditRows || opts.failAudit
        ? {
            audit: {
              record: (entry: AuditEntryInput) => {
                if (opts.failAudit) return Promise.reject(new Error('admin_audit is unwritable'));
                opts.auditRows?.push(entry);
                return Promise.resolve();
              },
            },
          }
        : {}),
      // ADR 0482 — the step: a throw puts every fake store back as it was.
      transaction: ((run: RunInTransaction): RunInTransaction =>
        opts.failCommit
          ? async (work) => {
              await run(work);
              throw new CommitOutcomeUnknownError(new Error('connection lost during COMMIT'), async () => opts.failCommit !== 'open');
            }
          : run)(
        inMemoryTransaction(() => {
          const sqlRows = new Map(sqlState.rows);
          const pathRows = new Map(pathState.rows);
          const capRows = new Map(capState.rows);
          return () => {
            sqlState.rows = sqlRows;
            pathState.rows = pathRows;
            capState.rows = capRows;
          };
        }),
      ),
      ...(opts.mcpToolGrantStore ? { mcpToolGrantStore: opts.mcpToolGrantStore } : {}),
      ...(opts.registryCalls
        ? {
            publicPathGrants: {
              setGranted: (_id: string, prefixes: ReadonlySet<string>) => {
                opts.registryCalls?.push([...prefixes].sort());
              },
            } as never,
          }
        : {}),
      ...(opts.logLines ? { log: (m: string) => opts.logLines?.push(m) } : {}),
      ...(opts.onGrantsChanged ? { onGrantsChanged: opts.onGrantsChanged } : {}),
      ...(opts.onGrantsWritten ? { onGrantsWritten: opts.onGrantsWritten } : {}),
      ...(opts.uninstalling ? { uninstalling: opts.uninstalling } : {}),
    }),
  );

  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address() as AddressInfo;

  Object.assign(harness, {
    baseUrl: `http://127.0.0.1:${String(port)}`,
    registry,
    installService,
    sqlState,
    pathState,
    capState,
    close: () =>
      new Promise<void>((resolve) => server.close(() => resolve())),
  });
  return harness as Harness;
}

function grantsUrl(h: Harness): string {
  return `${h.baseUrl}/api/v1/admin/runtime/installed/${encodeURIComponent(PLUGIN)}/grants`;
}

function putGrants(h: Harness, body: unknown): Promise<FetchResponse> {
  return fetch(grantsUrl(h), {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// ── consent may never exceed the declaration ───────────────────────────────

void describe('#470 C16 — consent cannot exceed the declaration', () => {
  void it('refuses `sql: true` for a plugin that declares no permissions.sql', async () => {
    const h = await makeHarness({
      declareSql: false,
      activationNeedsSql: false,
    });
    try {
      const res = await putGrants(h, { sql: true });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { code: string; message: string };
      assert.equal(body.code, 'runtime.sql_not_declared');
      assert.match(body.message, /consent cannot exceed the declaration/);
      assert.equal(
        h.sqlState.rows.size,
        0,
        'a refused consent must not write a row',
      );
    } finally {
      await h.close();
    }
  });

  void it('refuses a public path the manifest never declared', async () => {
    const h = await makeHarness({ declarePaths: [P_ONE] });
    try {
      const res = await putGrants(h, { public_paths: [P_ONE, P_TWO] });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, 'runtime.public_path_not_declared');
      assert.equal(
        h.pathState.rows.size,
        0,
        'the DECLARED half must not be written either — the request is refused whole',
      );
    } finally {
      await h.close();
    }
  });

  void it('refuses a body that speaks to no grant at all', async () => {
    const h = await makeHarness();
    try {
      const res = await putGrants(h, { sqll: true });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, 'runtime.invalid_grants');
    } finally {
      await h.close();
    }
  });
});

// ── the consent record records the consenting party ────────────────────────

void describe('#470 C16 — granted_by comes from the session', () => {
  void it('writes the session identity, and the manifest ledger, ignoring the body', async () => {
    const h = await makeHarness();
    try {
      const res = await putGrants(h, {
        sql: true,
        // Both are attacker-controlled in the general case and both must be
        // ignored: a consent record the consenting party can dictate records
        // nothing, and a body-supplied ledger would let this route grant a
        // table no administrator ever saw named.
        granted_by: 'attacker@example.com',
        ledger: 'plg_test_grants_somewhere_else',
      });
      assert.equal(res.status, 200);
      const row = h.sqlState.rows.get(PLUGIN);
      assert.ok(row, 'the grant must be written');
      assert.equal(row.grantedBy, ADMIN);
      assert.equal(row.ledger, LEDGER);
    } finally {
      await h.close();
    }
  });

  void it('writes the session identity on public-path grants too', async () => {
    const h = await makeHarness({ activationNeedsSql: false });
    try {
      const res = await putGrants(h, { public_paths: [P_ONE] });
      assert.equal(res.status, 200);
      const row = h.pathState.rows.get(pathKey(PLUGIN, P_ONE));
      assert.equal(row?.grantedBy, ADMIN);
    } finally {
      await h.close();
    }
  });
});

// ── the grant takes effect without a restart ───────────────────────────────

void describe('#470 C16 — the grant takes effect in-process', () => {
  void it('re-activates and reports `active` — no restart', async () => {
    // Start from the state issue #817 describes: declared, ungranted, and the
    // plugin errored because its activate() could not reach the database.
    // SQL only, so `missing` speaks to exactly the grant under test.
    const h = await makeHarness({ declarePaths: [] });
    try {
      await h.registry.markActivationFailed(PLUGIN, 'ungranted');
      await h.registry.register({
        ...h.registry.get(PLUGIN)!,
        status: 'errored',
      });
      assert.equal(h.registry.get(PLUGIN)?.status, 'errored');

      const before = h.activations;
      const res = await putGrants(h, { sql: true });
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        state: string;
        granted: { sql: boolean };
        missing: unknown[];
        last_activation_error: string | null;
      };

      assert.equal(
        h.activations,
        before + 1,
        'the route must re-activate the plugin, not just write a row',
      );
      assert.equal(body.state, 'active', 'the resulting state is reported back');
      assert.equal(body.granted.sql, true);
      assert.deepEqual(body.missing, []);
      assert.equal(
        body.last_activation_error,
        null,
        'the stale failure must be cleared, or the panel keeps showing a fixed problem',
      );
      assert.equal(h.registry.get(PLUGIN)?.status, 'active');
    } finally {
      await h.close();
    }
  });

  void it('#2043 — tells the kernel after the re-activation, and a failing follow-up does not fail the consent', async () => {
    // What is derived from a grant (which plugin is the moderation engine)
    // must be current when the answer goes out: the administrator granted SQL and
    // the engine status still said `ungranted` until a cache aged out.
    const seen: string[] = [];
    const h = await makeHarness({
      declarePaths: [],
      onGrantsChanged: (agentId) => {
        seen.push(`${agentId}:${h.registry.get(agentId)?.status ?? '?'}:${String(h.activations)}`);
        return Promise.reject(new Error('follow-up broke'));
      },
    });
    try {
      const before = h.activations ?? 0;
      const res = await putGrants(h, { sql: true });
      assert.equal(res.status, 200, 'the grant was written; the follow-up is not the consent');
      assert.deepEqual(seen, [`${PLUGIN}:active:${String(before + 1)}`], 'once, after the re-activation');
      const revoke = await putGrants(h, { sql: false });
      assert.equal(revoke.status, 200);
      assert.equal(seen.length, 2, 'a revoke changes the derived state too');
    } finally {
      await h.close();
    }
  });

  void it('#2043 — grant views are refreshed after the write and before the re-activation', async () => {
    // The engine re-subscribes its live moderations in activate(); with a
    // stale view the kernel refused that as "not the moderation engine".
    const seen: string[] = [];
    const h = await makeHarness({
      declarePaths: [],
      onGrantsWritten: (agentId) => {
        seen.push(`written:${h.sqlState.rows.has(agentId) ? 'granted' : 'none'}:${String(h.activations)}`);
        return Promise.resolve();
      },
      onGrantsChanged: () => {
        seen.push(`changed:${String(h.activations)}`);
        return Promise.resolve();
      },
    });
    try {
      const before = h.activations ?? 0;
      assert.equal((await putGrants(h, { sql: true })).status, 200);
      assert.deepEqual(seen, [`written:granted:${String(before)}`, `changed:${String(before + 1)}`]);
    } finally {
      await h.close();
    }
  });

  void it('revoking takes the plugin back to `errored`, with the reason and the remedy', async () => {
    const h = await makeHarness({ grantedSql: LEDGER, declarePaths: [] });
    try {
      const res = await putGrants(h, { sql: false });
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        state: string;
        granted: { sql: boolean };
        missing: { kind: string; ledger?: string }[];
        last_activation_error: string | null;
      };

      assert.equal(
        body.state,
        'errored',
        'the route reports what the re-activation actually did, not that the write succeeded',
      );
      assert.equal(body.granted.sql, false);
      assert.deepEqual(body.missing, [{ kind: 'sql', ledger: LEDGER }]);
      // Item 4 of C16: the activation error names the missing grant AND where
      // to fix it. Before this, an administrator got "stays unavailable until the
      // grant is recorded" with no way to record one.
      assert.match(body.last_activation_error ?? '', /permissions\.sql/);
      assert.match(body.last_activation_error ?? '', /grants/);
      assert.equal(h.sqlState.rows.size, 0);
    } finally {
      await h.close();
    }
  });

  void it('reports a grant left over for a ledger the manifest no longer declares', async () => {
    // A plugin update that moves its ledger must not carry the old consent
    // forward — the administrator granted a specific table.
    const h = await makeHarness({
      grantedSql: 'plg_test_grants_old',
      declarePaths: [],
    });
    try {
      const res = await fetch(grantsUrl(h));
      const body = (await res.json()) as {
        granted: { sql: boolean; sql_ledger: string | null };
        missing: { kind: string }[];
      };
      assert.equal(body.granted.sql, false, 'a stale ledger is not consent');
      assert.equal(
        body.granted.sql_ledger,
        'plg_test_grants_old',
        'what IS on record is still shown, so "not granted" and "granted elsewhere" stay distinguishable',
      );
      assert.deepEqual(body.missing, [{ kind: 'sql', ledger: LEDGER }]);
    } finally {
      await h.close();
    }
  });
});

// ── a revoked grant denies at the next activation ──────────────────────────

void describe('#470 C16 — a revoked grant denies the pool', () => {
  void it('the next SQL gate throws SqlPermissionError(ungranted)', async () => {
    const h = await makeHarness({ grantedSql: LEDGER });
    try {
      const res = await putGrants(h, { sql: false });
      assert.equal(res.status, 200);

      // What the next activation does: read the grant, then build the gate.
      const row = h.sqlState.rows.get(PLUGIN);
      const gate = createSqlGate({
        agentId: PLUGIN,
        catalog: makeCatalog({ declareSql: true, declarePaths: [] }),
        granted: row?.ledger === LEDGER,
        legacyCapabilities: [],
        log: () => undefined,
      });
      assert.throws(
        () => {
          gate('graphPool');
        },
        (err: unknown) => {
          assert.ok(err instanceof SqlPermissionError);
          assert.equal(
            err.reason,
            'ungranted',
            "'ungranted' is the administrator's to fix; 'undeclared' would send the administrator chasing the plugin author",
          );
          return true;
        },
      );
    } finally {
      await h.close();
    }
  });
});

// ── the ledger is exclusive ────────────────────────────────────────────────

void describe('#470 C16 — ledger collisions are named, not raw 23505s', () => {
  void it('answers 409 when another plugin already owns the ledger', async () => {
    const sqlState: SqlStoreState = { rows: new Map() };
    sqlState.rows.set('@other/plugin', {
      pluginId: '@other/plugin',
      ledger: LEDGER,
      grantedBy: 'someone@example.com',
      grantedAt: new Date(),
    });
    const h = await makeHarness({ sqlStore: makeSqlStore(sqlState) });
    try {
      const res = await putGrants(h, { sql: true });
      assert.equal(res.status, 409);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, 'runtime.ledger_already_owned');
    } finally {
      await h.close();
    }
  });
});

// #2730 — a failed grant write answers its code and a fixed text, not the cause.
void describe('#2730 · a failed grant write answers a neutral text', () => {
  void it('answers runtime.update_failed without the store error', async () => {
    const sqlState: SqlStoreState = { rows: new Map(), failGrant: new Error('internal-detail: relation is locked') };
    const h = await makeHarness({ sqlStore: makeSqlStore(sqlState) });
    try {
      const res = await putGrants(h, { sql: true });
      assert.equal(res.status, 500);
      const text = await res.text();
      assert.doesNotMatch(text, /internal-detail/);
      const body = JSON.parse(text) as { code: string; message: string };
      assert.equal(body.code, 'runtime.update_failed');
      assert.equal(body.message, CHANGE_FAILED_TEXT);
    } finally {
      await h.close();
    }
  });
});

// ── no database ────────────────────────────────────────────────────────────

void describe('#470 C16 — no database configured', () => {
  void it('keeps the combined view but refuses reads and writes that need a pool', async () => {
    const h = await makeHarness({
      pathStore: createLazyPublicPathGrantStore(() => undefined),
      sqlStore: createServiceRegistryBackedSqlGrantStore(() => undefined),
    });
    try {
      assert.equal((await fetch(grantsUrl(h))).status, 200);
      const alias = grantsUrl(h).replace(/grants$/, 'public-paths');
      for (const response of [
        await fetch(alias),
        await fetch(alias, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ paths: [P_ONE] }),
        }),
        await putGrants(h, { public_paths: [P_ONE] }),
        await putGrants(h, { public_paths: [] }),
      ]) {
        assert.equal(response.status, 503);
        assert.equal((await response.json() as { code: string }).code, 'runtime.public_paths_unavailable');
      }
      for (const sql of [true, false]) {
        const response = await putGrants(h, { sql });
        assert.equal(response.status, 503);
        assert.equal((await response.json() as { code: string }).code, 'runtime.sql_grants_unavailable');
      }
    } finally {
      await h.close();
    }
  });

  void it('answers 503 rather than pretending the grant was recorded', async () => {
    const h = await makeHarness({ sqlStore: null, activationNeedsSql: false });
    try {
      const res = await putGrants(h, { sql: true });
      assert.equal(res.status, 503);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, 'runtime.sql_grants_unavailable');
    } finally {
      await h.close();
    }
  });
});

// ── the old route still works ──────────────────────────────────────────────

void describe('#470 C16 — the /public-paths alias keeps its contract', () => {
  void it('keeps the original approval when another path changes or the same set is saved', async () => {
    const h = await makeHarness({ grantedPaths: [P_ONE, P_TWO] });
    try {
      const first = h.pathState.rows.get(pathKey(PLUGIN, P_ONE));
      for (const paths of [[P_ONE], [P_ONE], [P_ONE, P_TWO]]) {
        assert.equal((await putGrants(h, { public_paths: paths })).status, 200);
        assert.equal(h.pathState.rows.get(pathKey(PLUGIN, P_ONE)), first);
      }
      assert.equal(h.pathState.rows.get(pathKey(PLUGIN, P_TWO))?.grantedBy, ADMIN);
    } finally {
      await h.close();
    }
  });

  void it('GET answers the old shape', async () => {
    const h = await makeHarness({
      grantedPaths: [P_ONE],
      activationNeedsSql: false,
    });
    try {
      const res = await fetch(
        `${h.baseUrl}/api/v1/admin/runtime/installed/${encodeURIComponent(PLUGIN)}/public-paths`,
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        id: string;
        declared: string[];
        paths: { path: string; granted: boolean }[];
        orphaned: string[];
      };
      assert.equal(body.id, PLUGIN);
      assert.deepEqual(body.declared, [P_ONE, P_TWO]);
      assert.deepEqual(body.paths, [
        { path: P_ONE, granted: true },
        { path: P_TWO, granted: false },
      ]);
      assert.deepEqual(body.orphaned, []);
    } finally {
      await h.close();
    }
  });

  void it('PUT still takes { paths } and answers { id, paths }', async () => {
    const h = await makeHarness({
      grantedPaths: [P_ONE],
      activationNeedsSql: false,
    });
    try {
      // The complete set: grants P_TWO, revokes P_ONE.
      const res = await fetch(
        `${h.baseUrl}/api/v1/admin/runtime/installed/${encodeURIComponent(PLUGIN)}/public-paths`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ paths: [P_TWO] }),
        },
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { id: string; paths: string[] };
      assert.deepEqual(body, { id: PLUGIN, paths: [P_TWO] });
      assert.equal(h.pathState.rows.has(pathKey(PLUGIN, P_ONE)), false);
      assert.equal(h.pathState.rows.has(pathKey(PLUGIN, P_TWO)), true);
    } finally {
      await h.close();
    }
  });

  void it('PUT still refuses an undeclared path with the same code', async () => {
    const h = await makeHarness({
      declarePaths: [P_ONE],
      activationNeedsSql: false,
    });
    try {
      const res = await fetch(
        `${h.baseUrl}/api/v1/admin/runtime/installed/${encodeURIComponent(PLUGIN)}/public-paths`,
        {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ paths: ['/api/plugins/somebody-else/x'] }),
        },
      );
      assert.equal(res.status, 400);
      const body = (await res.json()) as { code: string };
      assert.equal(body.code, 'runtime.public_path_not_declared');
    } finally {
      await h.close();
    }
  });
});

// ── B6: consent does not outlive the plugin ────────────────────────────────

void describe('#470 C16 / B6 — uninstall clears both grant tables', () => {
  void it('removes the SQL grant and every public-path grant', async () => {
    const h = await makeHarness({
      grantedSql: LEDGER,
      grantedPaths: [P_ONE, P_TWO],
    });
    try {
      assert.equal(h.sqlState.rows.size, 1);
      assert.equal(h.pathState.rows.size, 2);

      await h.installService.uninstall(PLUGIN);

      assert.equal(h.sqlState.rows.size, 0, 'plugin_sql_grants must be empty');
      assert.equal(
        h.pathState.rows.size,
        0,
        'plugin_public_path_grants must be empty',
      );
      assert.equal(h.registry.has(PLUGIN), false);
    } finally {
      await h.close();
    }
  });

  void it('leaves another plugin’s grants alone', async () => {
    const h = await makeHarness({ grantedSql: LEDGER, grantedPaths: [P_ONE] });
    try {
      h.sqlState.rows.set('@other/plugin', {
        pluginId: '@other/plugin',
        ledger: 'plg_other_plugin_migrations',
        grantedBy: ADMIN,
        grantedAt: new Date(),
      });
      h.pathState.rows.set(pathKey('@other/plugin', '/api/plugins/other/x'), {
        pluginId: '@other/plugin',
        pathPrefix: '/api/plugins/other/x',
        grantedBy: ADMIN,
        grantedAt: new Date(),
      });

      await h.installService.uninstall(PLUGIN);

      assert.equal(h.sqlState.rows.size, 1);
      assert.ok(h.sqlState.rows.has('@other/plugin'));
      assert.equal(h.pathState.rows.size, 1);
    } finally {
      await h.close();
    }
  });

  void it('a reinstall under the same id starts un-granted', async () => {
    const h = await makeHarness({
      grantedSql: LEDGER,
      grantedPaths: [P_ONE, P_TWO],
    });
    try {
      await h.installService.uninstall(PLUGIN);
      await h.registry.register({
        id: PLUGIN,
        installed_version: '0.2.0',
        installed_at: new Date().toISOString(),
        status: 'active',
        config: {},
      });

      const res = await fetch(grantsUrl(h));
      const body = (await res.json()) as {
        granted: { sql: boolean; public_paths: string[] };
        missing: unknown[];
      };
      assert.equal(
        body.granted.sql,
        false,
        'the new package must not inherit the old one’s database',
      );
      assert.deepEqual(
        body.granted.public_paths,
        [],
        'nor its unauthenticated surface',
      );
      assert.equal(body.missing.length, 3);
    } finally {
      await h.close();
    }
  });
});

// ── the view ───────────────────────────────────────────────────────────────

void describe('a consent change while the plugin is being uninstalled', () => {
  void it('answers 409 runtime.uninstalling and writes nothing', async () => {
    const sqlState: SqlStoreState = { rows: new Map() };
    const h = await makeHarness({ sqlStore: makeSqlStore(sqlState), uninstalling: (id) => id === PLUGIN });
    try {
      const res = await putGrants(h, { sql: true });
      assert.equal(res.status, 409);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.uninstalling');
      assert.equal(sqlState.rows.size, 0);
    } finally {
      await h.close();
    }
  });
});

void describe('#470 C16 — one consent change per plugin at a time', () => {
  void it('refuses a second overlapping PUT with 409 instead of interleaving', async () => {
    // `applyGrants` is a read-modify-write across two stores AND the in-memory
    // routing registry, and it is not a transaction. Interleaved, one request's
    // revoke can delete a row while the other's `setGranted` puts that prefix
    // back into the registry — a prefix answering WITHOUT A SESSION whose
    // consent row is gone. The refusal is what makes that unreachable.
    //
    // The overlap is forced with a store whose `grant` blocks until this test
    // lets it finish; a race that depends on timing would prove nothing.
    let releaseFirst = (): void => {};
    const blocked = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const sqlState: SqlStoreState = { rows: new Map() };
    const inner = makeSqlStore(sqlState);
    let firstGrantStarted = (): void => {};
    const started = new Promise<void>((resolve) => {
      firstGrantStarted = resolve;
    });
    const slowStore: PluginSqlGrantStore = {
      ...inner,
      grant: async (pluginId, ledger, grantedBy) => {
        firstGrantStarted();
        await blocked;
        await inner.grant(pluginId, ledger, grantedBy);
      },
    };

    const h = await makeHarness({ sqlStore: slowStore });
    try {
      const first = putGrants(h, { sql: true });
      await started;
      const second = await putGrants(h, { sql: false });

      assert.equal(second.status, 409);
      const body = (await second.json()) as { code: string };
      assert.equal(body.code, 'runtime.grants_in_flight');
      // The refused request wrote NOTHING — not even the revoke it asked for.
      assert.equal(sqlState.rows.size, 0);

      releaseFirst();
      const firstRes = await first;
      assert.equal(firstRes.status, 200);
      assert.equal(sqlState.rows.get(PLUGIN)?.ledger, LEDGER);

      // And the exclusion is RELEASED, not leaked: the next request goes
      // through. A guard that never clears would turn one slow re-activation
      // into a permanently unusable consent surface.
      const third = await putGrants(h, { sql: false });
      assert.equal(third.status, 200);
      assert.equal(sqlState.rows.size, 0);
    } finally {
      releaseFirst();
      await h.close();
    }
  });

  void it('releases the exclusion when the write throws', async () => {
    const sqlState: SqlStoreState = {
      rows: new Map(),
      failGrant: new Error('pool is gone'),
    };
    const h = await makeHarness({ sqlStore: makeSqlStore(sqlState) });
    try {
      const failed = await putGrants(h, { sql: true });
      assert.equal(failed.status, 500);
      // Not 409 — the previous request's failure must not leave the plugin
      // locked out of its own consent surface.
      const after = await putGrants(h, { sql: false });
      assert.equal(after.status, 200);
    } finally {
      await h.close();
    }
  });
});

void describe('#470 C16 — GET /grants describes the whole ask', () => {
  void it('reports declaration, consent, state and what is missing', async () => {
    const h = await makeHarness({
      grantedSql: LEDGER,
      grantedPaths: [P_ONE],
    });
    try {
      const res = await fetch(grantsUrl(h));
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        id: string;
        declared: {
          sql: { ledger: string } | null;
          public_paths: string[];
          optional_requires: string[];
        };
        granted: { sql: boolean; public_paths: string[] };
        state: string;
        missing: { kind: string; path?: string }[];
      };
      assert.equal(body.id, PLUGIN);
      assert.equal(body.declared.sql?.ledger, LEDGER);
      assert.deepEqual(body.declared.public_paths, [P_ONE, P_TWO]);
      assert.deepEqual(body.declared.optional_requires, ['someOptional@^1']);
      assert.equal(body.granted.sql, true);
      assert.deepEqual(body.granted.public_paths, [P_ONE]);
      assert.equal(body.state, 'active');
      assert.deepEqual(body.missing, [{ kind: 'public_path', path: P_TWO }]);
    } finally {
      await h.close();
    }
  });

  void it('404s for a plugin that is not installed', async () => {
    const h = await makeHarness();
    try {
      const res = await fetch(
        `${h.baseUrl}/api/v1/admin/runtime/installed/@test%2Fnope/grants`,
      );
      assert.equal(res.status, 404);
    } finally {
      await h.close();
    }
  });
});

// ── ADR 0482 — one step: the consent rows and their audit row ─────────────────

void describe('ADR 0482 — a consent change commits with its audit row or not at all', () => {
  void it('a failing audit write answers 500 and leaves every grant, the routing registry and the plugin as they were', async () => {
    const registryCalls: Array<readonly string[]> = [];
    const sandboxTeardowns: Array<readonly [string, string]> = [];
    const h = await makeHarness({
      grantedPaths: [P_ONE],
      declareCaps: ['kernel:sandbox'],
      grantedCaps: ['kernel:sandbox'],
      failAudit: true,
      registryCalls,
      sandboxTeardowns,
    });
    try {
      const activationsBefore = h.activations;
      const res = await putGrants(h, { sql: true, public_paths: [P_TWO], kernel_capabilities: [] });
      assert.equal(res.status, 500);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.update_failed');
      assert.equal(h.sqlState.rows.size, 0, 'no SQL grant');
      assert.deepEqual([...h.pathState.rows.values()].map((r) => r.pathPrefix), [P_ONE], 'the old path stays, the new one is not written');
      assert.equal(h.capState.rows.size, 1, 'the capability stays granted');
      // The step rolled back and the registry was never told of the change:
      // it is not rewritten, and no re-read can close the prefix that stays.
      assert.deepEqual(registryCalls, []);
      assert.deepEqual(sandboxTeardowns, [], 'no sandbox removed for a revoke that did not happen');
      assert.equal(h.activations, activationsBefore, 'no re-activation');
    } finally {
      await h.close();
    }
  });

  void it('a commit whose outcome is unknown re-reads the routing registry from the table', async () => {
    const registryCalls: Array<readonly string[]> = [];
    const h = await makeHarness({
      declareSql: false,
      activationNeedsSql: false,
      grantedPaths: [P_ONE],
      failCommit: true,
      registryCalls,
    });
    try {
      const res = await putGrants(h, { public_paths: [P_TWO] });
      assert.equal(res.status, 500);
      assert.deepEqual(registryCalls, [[], [P_TWO]], 'closed first, then what the table holds now');
    } finally {
      await h.close();
    }
  });

  void it('a commit that may still arrive closes the public paths instead of trusting the table', async () => {
    const registryCalls: Array<readonly string[]> = [];
    const h = await makeHarness({
      declareSql: false,
      activationNeedsSql: false,
      grantedPaths: [P_ONE],
      failCommit: 'open',
      registryCalls,
    });
    try {
      assert.equal((await putGrants(h, { public_paths: [P_TWO] })).status, 500);
      assert.deepEqual(registryCalls, [[]]);
    } finally {
      await h.close();
    }
  });

  void it('an unknown commit outcome closes the tool lists before any read that can stall', async () => {
    const SERVER = '00000000-0000-4000-8000-00000000000a';
    const registryCalls: Array<readonly string[]> = [];
    const order: string[] = [];
    const h = await makeHarness({
      declareSql: false,
      activationNeedsSql: false,
      declareMcp: true,
      grantedPaths: [P_ONE],
      failCommit: true,
      registryCalls: Object.assign(registryCalls, {
        push: (...calls: Array<readonly string[]>) => {
          order.push('paths re-read');
          return Array.prototype.push.apply(registryCalls, calls);
        },
      }),
      mcpToolGrantStore: {
        listServers: () => Promise.resolve([{ id: SERVER, name: 'reserved', catalogId: null, discoveredTools: [] } as unknown as McpServerRow]),
        listForPlugin: () => Promise.resolve([{ pluginId: PLUGIN, mcpServerId: SERVER, tools: ['read_a'] } as unknown as PluginMcpGrantRow]),
        setTools: () => Promise.resolve(),
        revoke: () => Promise.resolve(),
        reconcilePolicy: () => {
          order.push('lists closed');
          return Promise.resolve();
        },
      },
    });
    try {
      assert.equal((await putGrants(h, { mcp_tools: [{ server_id: SERVER, tools: [] }] })).status, 500);
      assert.deepEqual(order, ['lists closed', 'paths re-read']);
    } finally {
      await h.close();
    }
  });

  void it('an MCP change with an unknown commit outcome reconciles the reach policy', async () => {
    const SERVER = '00000000-0000-4000-8000-00000000000a';
    const calls: string[] = [];
    const store = (reconciled: string[] | undefined): PluginMcpToolGrantStore => {
      let granted = [{ pluginId: PLUGIN, mcpServerId: SERVER, tools: ['read_a'] } as unknown as PluginMcpGrantRow];
      return {
        listServers: () => Promise.resolve([{ id: SERVER, name: 'reserved', catalogId: null, discoveredTools: [] } as unknown as McpServerRow]),
        listForPlugin: () => Promise.resolve(granted),
        setTools: () => Promise.resolve(),
        revoke: () => {
          calls.push('revoke');
          granted = [];
          return Promise.resolve();
        },
        policyRefreshed: () => Promise.resolve(),
        policyPending: () => false,
        ...(reconciled
          ? {
              reconcilePolicy: (pluginId: string) => {
                calls.push('reconcile');
                reconciled.push(pluginId);
                return Promise.resolve();
              },
            }
          : {}),
      };
    };
    const body = { mcp_tools: [{ server_id: SERVER, tools: [] }] };

    const reconciled: string[] = [];
    const unknown = await makeHarness({
      declareSql: false,
      activationNeedsSql: false,
      declareMcp: true,
      failCommit: true,
      mcpToolGrantStore: store(reconciled),
    });
    try {
      assert.equal((await putGrants(unknown, body)).status, 500);
      assert.deepEqual(reconciled, [PLUGIN]);
      assert.deepEqual(calls, ['revoke', 'reconcile'], 'after the step, not inside it');
    } finally {
      await unknown.close();
    }

    // A confirmed rollback leaves the policy as it is.
    const untouched: string[] = [];
    const rolledBack = await makeHarness({
      declareSql: false,
      activationNeedsSql: false,
      declareMcp: true,
      failAudit: true,
      auditRows: [],
      mcpToolGrantStore: store(untouched),
    });
    try {
      assert.equal((await putGrants(rolledBack, body)).status, 500);
      assert.deepEqual(untouched, []);
    } finally {
      await rolledBack.close();
    }
  });

  void it('the view reports an MCP grant change the reach policy has not taken up', async () => {
    let pending = true;
    const h = await makeHarness({
      declareSql: false,
      activationNeedsSql: false,
      mcpToolGrantStore: {
        listServers: () => Promise.resolve([]),
        listForPlugin: () => Promise.resolve([]),
        setTools: () => Promise.resolve(),
        revoke: () => Promise.resolve(),
        policyRefreshed: () => Promise.resolve(),
        policyPending: (pluginId) => pending && pluginId === PLUGIN,
      },
    });
    try {
      // The consent route answers with this same view after its commit.
      assert.equal(((await (await fetch(grantsUrl(h))).json()) as { mcp_policy_pending?: boolean }).mcp_policy_pending, true);
      pending = false;
      assert.equal('mcp_policy_pending' in ((await (await fetch(grantsUrl(h))).json()) as object), false);
    } finally {
      await h.close();
    }
  });

  void it('a ledger owned by another plugin rolls back the paths written in the same request', async () => {
    const h = await makeHarness({ declarePaths: [P_ONE] });
    try {
      h.sqlState.rows.set('@other/plugin', {
        pluginId: '@other/plugin',
        ledger: LEDGER,
        grantedBy: 'x@example.com',
        grantedAt: new Date(),
      });
      const res = await putGrants(h, { sql: true, public_paths: [P_ONE] });
      assert.equal(res.status, 409);
      assert.equal(h.pathState.rows.size, 0, 'the path grant rolled back with the refused ledger');
    } finally {
      await h.close();
    }
  });

  void it('the routing registry learns the committed set only after the commit', async () => {
    const registryCalls: Array<readonly string[]> = [];
    const auditRows: AuditEntryInput[] = [];
    const h = await makeHarness({ declareSql: false, activationNeedsSql: false, grantedPaths: [P_ONE], registryCalls, auditRows });
    try {
      assert.equal((await putGrants(h, { public_paths: [P_TWO] })).status, 200);
      assert.deepEqual(registryCalls, [[P_TWO]], 'one call, with the committed set');
      assert.equal(auditRows.length, 1);
    } finally {
      await h.close();
    }
  });
});

// ── #1347 — every consent change leaves an audit row ─────────────────────────

void describe('#1347 — grant changes are audited with before/after', () => {
  void it('grant then revoke a public path writes two rows; the revoke keeps the history', async () => {
    const auditRows: AuditEntryInput[] = [];
    const logLines: string[] = [];
    const h = await makeHarness({
      declareSql: false,
      activationNeedsSql: false,
      auditRows,
      logLines,
    });
    try {
      assert.equal((await putGrants(h, { public_paths: [P_ONE] })).status, 200);
      assert.equal((await putGrants(h, { public_paths: [] })).status, 200);
      assert.equal(h.pathState.rows.size, 0, 'the revoke still deletes the grant row');
      assert.deepEqual(auditRows, [
        {
          actor: { id: ADMIN_UID, email: ADMIN },
          action: 'plugin.grants_change',
          target: `plugin:${PLUGIN}`,
          before: { public_paths: [], sql: null },
          after: { public_paths: [P_ONE], sql: null },
        },
        {
          actor: { id: ADMIN_UID, email: ADMIN },
          action: 'plugin.grants_change',
          target: `plugin:${PLUGIN}`,
          before: { public_paths: [P_ONE], sql: null },
          after: { public_paths: [], sql: null },
        },
      ]);
      assert.equal(logLines.length, 2);
      assert.match(logLines[0]!, /admin@example\.com changed consent for "@test\/grants": opened public paths \["\/api\/plugins\/test-grants\/hook"\]/);
      assert.match(logLines[1]!, /closed public paths/);
    } finally {
      await h.close();
    }
  });

  void it('records the SQL ledger grant and writes nothing for a no-op request', async () => {
    const auditRows: AuditEntryInput[] = [];
    const h = await makeHarness({ auditRows, logLines: [] });
    try {
      assert.equal((await putGrants(h, { sql: true })).status, 200);
      assert.equal((await putGrants(h, { sql: true })).status, 200);
      assert.equal(auditRows.length, 1, 'an unchanged grant is not a change');
      assert.deepEqual(auditRows[0]?.after, { public_paths: [], sql: { ledger: LEDGER } });
    } finally {
      await h.close();
    }
  });
});

// ── ADR-0407 — kernel capabilities without an agent ────────────────────────

const SANDBOX = 'kernel:sandbox';

interface CapView {
  declared: { kernel_capabilities: string[] };
  granted: { kernel_capabilities: string[] };
  missing: { kind: string; capability?: string }[];
  orphaned_kernel_capabilities: string[];
  kernel_capability_details: { id: string; name: string; tools: string[] }[];
}

void describe('ADR-0407 — kernel capabilities are a third grant of the consent surface', () => {
  const base = { declareSql: false, activationNeedsSql: false, declarePaths: [] as string[] };

  void it('a declared capability is missing until the administrator grants it, with name and tools', async () => {
    const h = await makeHarness({ ...base, declareCaps: [SANDBOX] });
    try {
      const view = (await (await fetch(grantsUrl(h))).json()) as CapView;
      assert.deepEqual(view.declared.kernel_capabilities, [SANDBOX]);
      assert.deepEqual(view.granted.kernel_capabilities, []);
      assert.deepEqual(view.missing, [{ kind: 'kernel_capability', capability: SANDBOX }]);
      assert.deepEqual(
        view.kernel_capability_details.map((d) => [d.id, d.tools]),
        [[SANDBOX, ['execute']]],
      );
    } finally {
      await h.close();
    }
  });

  void it('PUT grants it with the session identity, re-activates, and audits before/after', async () => {
    const auditRows: AuditEntryInput[] = [];
    const logLines: string[] = [];
    const h = await makeHarness({ ...base, declareCaps: [SANDBOX], auditRows, logLines });
    try {
      const before = h.activations;
      const res = await putGrants(h, { kernel_capabilities: [SANDBOX] });
      assert.equal(res.status, 200);
      const view = (await res.json()) as CapView;
      assert.deepEqual(view.granted.kernel_capabilities, [SANDBOX]);
      assert.deepEqual(view.missing, []);
      assert.equal(h.capState.rows.get(`${PLUGIN}::${SANDBOX}`), ADMIN);
      assert.ok(h.activations > before, 'the grant takes effect through a re-activation');
      assert.deepEqual(auditRows.map((r) => [r.action, r.before, r.after]), [
        [
          'plugin.grants_change',
          { public_paths: [], sql: null },
          { public_paths: [], sql: null, kernel_capabilities: [SANDBOX] },
        ],
      ]);
      assert.match(logLines[0]!, /granted kernel capabilities \["kernel:sandbox"\]/);
    } finally {
      await h.close();
    }
  });

  void it('an empty list revokes, and the revoke is audited', async () => {
    const auditRows: AuditEntryInput[] = [];
    const h = await makeHarness({ ...base, declareCaps: [SANDBOX], grantedCaps: [SANDBOX], auditRows, logLines: [] });
    try {
      assert.equal((await putGrants(h, { kernel_capabilities: [] })).status, 200);
      assert.equal(h.capState.rows.size, 0);
      assert.deepEqual(auditRows[0]?.after, { public_paths: [], sql: null });
    } finally {
      await h.close();
    }
  });

  void it('#2522 — a change that leaves kernel:sandbox ungranted removes the plugin\'s own sandbox', async () => {
    const sandboxTeardowns: Array<readonly [string, string]> = [];
    const h = await makeHarness({ ...base, declareCaps: [SANDBOX], grantedCaps: [SANDBOX], sandboxTeardowns });
    try {
      assert.equal((await putGrants(h, { kernel_capabilities: [SANDBOX] })).status, 200);
      assert.equal((await putGrants(h, {})).status, 400);
      assert.deepEqual(sandboxTeardowns, [], 'keeping or not naming the grant removes nothing');
      assert.equal((await putGrants(h, { kernel_capabilities: [] })).status, 200);
      assert.deepEqual(sandboxTeardowns, [[PLUGIN, 'revoke']]);
      assert.equal((await putGrants(h, { kernel_capabilities: [] })).status, 200);
      // Not conditioned on the prior state, which a failed read reports as "none".
      assert.deepEqual(sandboxTeardowns, [[PLUGIN, 'revoke'], [PLUGIN, 'revoke']]);
    } finally {
      await h.close();
    }
  });

  void it('#2522 — a revoke that could not be written removes no sandbox', async () => {
    const sandboxTeardowns: Array<readonly [string, string]> = [];
    const h = await makeHarness({ ...base, declareCaps: [SANDBOX], grantedCaps: [SANDBOX], sandboxTeardowns });
    try {
      h.capState.failRevoke = new Error('database down');
      assert.equal((await putGrants(h, { kernel_capabilities: [] })).status, 500);
      assert.deepEqual(sandboxTeardowns, []);
    } finally {
      await h.close();
    }
  });

  void it('#2522 — uninstall removes the plugin\'s own sandbox', async () => {
    const sandboxTeardowns: Array<readonly [string, string]> = [];
    const h = await makeHarness({ ...base, declareCaps: [SANDBOX], grantedCaps: [SANDBOX], sandboxTeardowns });
    try {
      await h.installService.uninstall(PLUGIN);
      assert.deepEqual(sandboxTeardowns, [[PLUGIN, 'uninstall']]);
      assert.equal(h.capState.rows.size, 0);
    } finally {
      await h.close();
    }
  });

  void it('a revoke that cannot be written fails loudly and leaves the grant on record', async () => {
    const h = await makeHarness({ ...base, declareCaps: [SANDBOX], grantedCaps: [SANDBOX] });
    try {
      h.capState.failRevoke = new Error('database down');
      const res = await putGrants(h, { kernel_capabilities: [] });
      assert.equal(res.status, 500);
      assert.equal(h.capState.rows.size, 1);
    } finally {
      await h.close();
    }
  });

  void it('re-sending a granted set keeps who granted it', async () => {
    const h = await makeHarness({ ...base, declareCaps: [SANDBOX], grantedCaps: [SANDBOX] });
    try {
      assert.equal((await putGrants(h, { kernel_capabilities: [SANDBOX] })).status, 200);
      assert.equal(h.capState.rows.get(`${PLUGIN}::${SANDBOX}`), 'someone-earlier@example.com');
    } finally {
      await h.close();
    }
  });

  void it('consent cannot exceed the declaration', async () => {
    const h = await makeHarness({ ...base, declareCaps: [] });
    try {
      const res = await putGrants(h, { kernel_capabilities: [SANDBOX] });
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.kernel_capability_not_declared');
      assert.equal(h.capState.rows.size, 0);
    } finally {
      await h.close();
    }
  });

  void it('refuses a malformed list and a request without a database', async () => {
    const h = await makeHarness({ ...base, declareCaps: [SANDBOX] });
    try {
      const bad = await putGrants(h, { kernel_capabilities: 'kernel:sandbox' });
      assert.equal(bad.status, 400);
      assert.equal(((await bad.json()) as { code: string }).code, 'runtime.invalid_grants');
    } finally {
      await h.close();
    }
    const noDb = await makeHarness({ ...base, declareCaps: [SANDBOX], capStore: null });
    try {
      const res = await putGrants(noDb, { kernel_capabilities: [SANDBOX] });
      assert.equal(res.status, 503);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.kernel_capabilities_unavailable');
    } finally {
      await noDb.close();
    }
  });

  void it('a grant whose declaration is gone is shown as orphaned and is not in effect', async () => {
    const h = await makeHarness({ ...base, declareCaps: [], grantedCaps: [SANDBOX] });
    try {
      const view = (await (await fetch(grantsUrl(h))).json()) as CapView;
      assert.deepEqual(view.granted.kernel_capabilities, []);
      assert.deepEqual(view.orphaned_kernel_capabilities, [SANDBOX]);
    } finally {
      await h.close();
    }
  });

  void it('uninstall removes the plugin\'s kernel-capability grants', async () => {
    const h = await makeHarness({ ...base, declareCaps: [SANDBOX], grantedCaps: [SANDBOX] });
    try {
      h.capState.rows.set(`@other/plugin::${SANDBOX}`, ADMIN);
      await h.installService.uninstall(PLUGIN);
      assert.deepEqual([...h.capState.rows.keys()], [`@other/plugin::${SANDBOX}`]);
    } finally {
      await h.close();
    }
  });
});

void describe('idaria-admin#51 — a save from a stale view is refused', () => {
  async function revisionOf(h: Harness): Promise<string> {
    const view = (await (await fetch(grantsUrl(h))).json()) as { revision: string | null };
    assert.equal(typeof view.revision, 'string');
    return view.revision as string;
  }

  void it('a path revoked elsewhere since the panel loaded is not granted again', async () => {
    const h = await makeHarness({ declareSql: false, activationNeedsSql: false, grantedPaths: [P_ONE, P_TWO] });
    try {
      const loaded = await revisionOf(h);
      // Another tab revokes P_TWO.
      assert.equal((await putGrants(h, { public_paths: [P_ONE], expected_revision: loaded })).status, 200);
      // The stale panel saves its whole form, which still has P_TWO ticked.
      const stale = await putGrants(h, { public_paths: [P_ONE, P_TWO], expected_revision: loaded });
      assert.equal(stale.status, 409);
      const body = (await stale.json()) as { code: string; expected_revision: string; current_revision: string };
      assert.equal(body.code, 'runtime.grants_revision_conflict');
      assert.equal(body.expected_revision, loaded);
      assert.equal(body.current_revision, await revisionOf(h));
      assert.equal(h.pathState.rows.has(pathKey(PLUGIN, P_TWO)), false, 'the revoked path stays revoked');
      // After a reload the same change goes through.
      assert.equal((await putGrants(h, { public_paths: [P_ONE, P_TWO], expected_revision: body.current_revision })).status, 200);
      assert.equal(h.pathState.rows.has(pathKey(PLUGIN, P_TWO)), true);
    } finally {
      await h.close();
    }
  });

  void it('the revision covers every grant of the surface and moves with each change', async () => {
    const h = await makeHarness({ declareCaps: [SANDBOX], activationNeedsSql: false });
    try {
      const r0 = await revisionOf(h);
      assert.equal((await putGrants(h, { sql: true, expected_revision: r0 })).status, 200);
      const r1 = await revisionOf(h);
      assert.notEqual(r1, r0);
      assert.equal((await putGrants(h, { kernel_capabilities: [SANDBOX], expected_revision: r1 })).status, 200);
      const r2 = await revisionOf(h);
      assert.notEqual(r2, r1);
      assert.equal((await putGrants(h, { sql: false, expected_revision: r1 })).status, 409);
    } finally {
      await h.close();
    }
  });

  void it('a save whose base cannot be read is refused with 503 and writes nothing', async () => {
    const h = await makeHarness({ declareSql: false, activationNeedsSql: false, grantedPaths: [P_ONE] });
    try {
      const loaded = await revisionOf(h);
      h.pathState.failList = new Error('database down');
      const res = await putGrants(h, { public_paths: [P_ONE, P_TWO], expected_revision: loaded });
      assert.equal(res.status, 503);
      assert.equal(((await res.json()) as { code: string }).code, 'runtime.grants_unreadable');
      assert.equal(h.pathState.rows.has(pathKey(PLUGIN, P_TWO)), false);
    } finally {
      await h.close();
    }
  });

  void it('a save without a revision is applied as before, and a malformed one is refused', async () => {
    const h = await makeHarness({ declareSql: false, activationNeedsSql: false, grantedPaths: [P_ONE] });
    try {
      assert.equal((await putGrants(h, { public_paths: [] })).status, 200);
      assert.equal((await putGrants(h, { public_paths: [], expected_revision: 7 })).status, 400);
      assert.equal((await putGrants(h, { public_paths: [], expected_revision: '' })).status, 400);
    } finally {
      await h.close();
    }
  });
});
