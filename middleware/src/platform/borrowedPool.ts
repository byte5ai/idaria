/**
 * Lifecycle guard for the pool a plugin borrows. Epic #470, item C7 / G4.
 *
 * WHY THIS EXISTS
 * ---------------
 * `graphPool` is not a copy of the administrator's database handle, it IS the
 * handle — the same `pg.Pool` core writes user data through. `services.get`
 * previously returned it naked, which meant one line in one plugin
 *
 *     ctx.services.get<Pool>('graphPool')?.end();
 *
 * tore down the connection pool for the entire middleware. That is not
 * hypothetical in this repo: `routes/adminEmbeddingProvider.ts` documents the
 * same class of bug having already happened once, on the pool the kernel
 * captured.
 *
 * C7 is the change that widens who can reach the pool — from a short audited
 * allowlist to any plugin an administrator grants — so it is the change that owes
 * the guard.
 *
 * WHAT IS AND IS NOT BLOCKED
 * --------------------------
 * `query` and `connect` pass through. For a plugin that is not bundled, every
 * statement first goes through the table guard (ADR-0255,
 * `sqlTableGuard.ts`): a SQL grant covers the plugin's own tables, and a
 * statement naming a kernel table is refused. #2527 / ADR-0408 — such a
 * borrower gets a facade, not the pool: a frozen object with `query` and
 * `connect` (and `end`, which refuses), and from `connect()` a client facade
 * with `query` and `release`. Nothing else of the pool or the client is
 * reachable (listeners that receive core's raw clients, the connection
 * options, `Client`, the wire connection, `_`-prefixed internals, members
 * `pg` adds later). The Hub plugins that borrow the pool use exactly these
 * members. Bundled modules are reviewed in this repository, hand the pool to
 * stores typed on `pg` (a listen connection uses client listeners) and keep
 * the lifecycle-guarded pool below.
 *
 * What is blocked for every borrower is LIFECYCLE: `end` and the listener-clearing methods.
 * Those are core's to call, they affect every other consumer of the pool, and
 * no plugin has a legitimate reason to reach for them — a plugin does not own
 * the pool, it borrows it.
 *
 * A borrowed client from `connect()` is wrapped too. `client.release()` must
 * keep working (a plugin that cannot return a connection would leak the pool
 * dry), but a `PoolClient` also exposes the pool it came from, which would be
 * a trivial way around the guard.
 */

import type { Pool, PoolClient } from 'pg';

import { checkedPluginStatement } from './sqlTableGuard.js';

/** Thrown when a plugin reaches for the pool's lifecycle instead of its data. */
export class PoolLifecycleError extends Error {
  public readonly pluginId: string;
  public readonly method: string;

  constructor(pluginId: string, method: string) {
    super(
      `plugin '${pluginId}' called graphPool.${method}() — the pool is the administrator's, shared with core, and is borrowed rather than owned. ` +
        'Use query() or connect(); lifecycle belongs to the middleware that opened it.',
    );
    this.name = 'PoolLifecycleError';
    this.pluginId = pluginId;
    this.method = method;
  }
}

/** Pool methods a borrower must not call. `end` destroys the shared pool;
 *  the listener removers would silently unhook core's own error handling. */
const FORBIDDEN_POOL_METHODS: ReadonlySet<string> = new Set([
  'end',
  'removeAllListeners',
]);

export interface BorrowPoolOptions {
  /** ADR-0255 — check each statement against the kernel's tables. Set for
   *  every plugin that is not bundled; such a plugin gets the facade. */
  readonly guardStatements?: boolean;
}

/**
 * A `query` that checks its statement before it runs. A refusal arrives the
 * way the caller expects an error: through the callback when one is passed,
 * as a rejected promise otherwise.
 */
function guardedQuery(
  query: (...args: unknown[]) => unknown,
  pluginId: string,
): (...args: unknown[]) => unknown {
  return function query_(...args: unknown[]): unknown {
    let statement: unknown;
    try {
      statement = checkedPluginStatement(pluginId, args[0]);
    } catch (err) {
      const callback = args[args.length - 1];
      if (typeof callback === 'function') {
        queueMicrotask(() => (callback as (e: unknown) => void)(err));
        return undefined;
      }
      return Promise.reject(err);
    }
    return query(statement, ...args.slice(1));
  };
}

/**
 * #2527 / ADR-0408 — the pool a plugin that is not bundled gets: exactly
 * `query` and `connect`, closures over the pool (no `bind`, no Proxy), every
 * statement through the table guard; `end` refuses with the lifecycle error.
 */
function guardedPoolFacade(pool: Pool, pluginId: string): Pool {
  const query = guardedQuery((...args: unknown[]) => (pool.query as (...a: unknown[]) => unknown)(...args), pluginId);
  const connect = async (): Promise<PoolClient> => guardedClientFacade(await pool.connect(), pluginId);
  return Object.freeze({
    query: (...args: unknown[]) => query(...args),
    // pg's callback form too: a callback the facade ignored would leave the
    // connection checked out for good
    connect(callback?: unknown): Promise<PoolClient> | undefined {
      if (typeof callback !== 'function') return connect();
      const done = callback as (err: unknown, client?: PoolClient, release?: (err?: Error | boolean) => void) => void;
      connect().then(
        (client) => done(undefined, client, (err?: Error | boolean) => client.release(err)),
        (err: unknown) => done(err),
      );
      return undefined;
    },
    end(): never {
      throw new PoolLifecycleError(pluginId, 'end');
    },
  }) as unknown as Pool;
}

/**
 * A checked-out client for a guarded borrower: `query` (guarded) and
 * `release`. After `release` the connection is back in the pool and may be
 * someone else's: `query` refuses and a second `release` does nothing.
 */
function guardedClientFacade(client: PoolClient, pluginId: string): PoolClient {
  let released = false;
  const query = guardedQuery((...args: unknown[]) => {
    if (released) throw new PoolLifecycleError(pluginId, 'connect().query after release()');
    return (client.query as (...a: unknown[]) => unknown)(...args);
  }, pluginId);
  return Object.freeze({
    query: (...args: unknown[]) => {
      try {
        return query(...args);
      } catch (err) {
        return Promise.reject(err);
      }
    },
    release: (err?: Error | boolean) => {
      if (released) return;
      released = true;
      client.release(err);
    },
  }) as unknown as PoolClient;
}

/**
 * Wrap the pool for one plugin: a facade for a plugin that is not bundled
 * ({@link guardedPoolFacade}), the lifecycle guard below for a bundled one.
 * The bundled form is a Proxy so the wrapper cannot drift
 * out of date as `pg`'s surface grows: a new passthrough method needs no
 * change here, while anything named in {@link FORBIDDEN_POOL_METHODS} throws
 * however it is reached.
 */
export function borrowPool(pool: Pool, pluginId: string, options: BorrowPoolOptions = {}): Pool {
  if (options.guardStatements === true) return guardedPoolFacade(pool, pluginId);
  return new Proxy(pool, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && FORBIDDEN_POOL_METHODS.has(prop)) {
        return () => {
          throw new PoolLifecycleError(pluginId, prop);
        };
      }
      if (prop === 'connect') {
        return async function connect(): Promise<PoolClient> {
          const client = await target.connect();
          return borrowClient(client, pluginId);
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      // Methods must stay bound to the REAL pool. `pg` keeps private state on
      // the instance, so a method invoked with the Proxy as `this` would read
      // through this trap on every internal property access.
      if (typeof value !== 'function') return value;
      return (value as (...args: unknown[]) => unknown).bind(target);
    },
  });
}

/**
 * Wrap a checked-out client so it cannot be used to reach the pool it came
 * from. `release` and `query` pass through — both are how a borrower is meant
 * to use a client.
 */
function borrowClient(client: PoolClient, pluginId: string): PoolClient {
  return new Proxy(client, {
    get(target, prop, receiver) {
      // `pg` hangs the owning Pool off the client. Without this the guard is
      // one property access deep: `(await pool.connect()).pool.end()`.
      if (prop === 'pool') {
        throw new PoolLifecycleError(pluginId, 'connect().pool');
      }
      if (typeof prop === 'string' && FORBIDDEN_POOL_METHODS.has(prop)) {
        return () => {
          throw new PoolLifecycleError(pluginId, `connect().${prop}`);
        };
      }
      const value = Reflect.get(target, prop, receiver) as unknown;
      if (typeof value !== 'function') return value;
      return (value as (...args: unknown[]) => unknown).bind(target);
    },
  });
}
