import type { Transaction } from '../platform/transaction.js';
import type { Pool } from 'pg';
import {
  GENERATED_OBJECTS_SERVICE_NAME,
  perCallerService,
  type GeneratedObjectDeleter,
  type GeneratedObjectsService,
} from '@idaria/plugin-api';

import { KERNEL_SERVICE_CALLER, type ServiceRegistry } from '../platform/serviceRegistry.js';

/**
 * ADR-0187 (#1986) — the kernel's record of generated files.
 *
 * Office and diagram plugins write generated files to their bucket under
 * content-addressed keys. `record` files each key under the producing turn's
 * person and chat (migration 0119, `generated_objects`). A release drops the
 * rows a chat deletion, a user purge or a full purge selects; a key left
 * without any row is deleted through the producer's deleter, and only then
 * its rows go. A producer that is not active (no deleter) or whose delete
 * fails keeps its rows marked as released: pending, never lost. A released
 * row no longer keeps its key alive and is retried when its producer
 * registers a deleter again and by `retryReleased`, which the kernel runs
 * on a timer.
 */

export interface GeneratedObjectRow {
  readonly storageKey: string;
  readonly producer: string;
  /** '' when the turn had no resolved person. */
  readonly ownerIdariaUserId: string;
  /** '' when the turn had no chat scope. */
  readonly scope: string;
  /** Set by `select`: a release wanted the row gone and its object is still pending. */
  readonly released?: boolean;
}

/**
 * What a release selects. `scope` alone or with its owner; `all` for a full
 * purge; `released` for the pending rows of earlier releases (one producer or all).
 */
export type GeneratedObjectFilter =
  | { readonly ownerIdariaUserId: string }
  | { readonly scope: string; readonly ownerIdariaUserId?: string }
  | { readonly all: true }
  | { readonly released: true; readonly producer?: string };

export interface GeneratedObjectStore {
  /** ADR 0482 — with `tx` the row joins the caller's step. */
  insert(row: GeneratedObjectRow, tx?: Transaction): Promise<void>;
  /** With `tx` the read runs in the caller's step. */
  select(filter: GeneratedObjectFilter, tx?: Transaction): Promise<GeneratedObjectRow[]>;
  /** Keys (per producer) that keep a row outside `rows` that is not released. */
  stillReferenced(rows: readonly GeneratedObjectRow[]): Promise<Set<string>>;
  remove(rows: readonly GeneratedObjectRow[]): Promise<void>;
  /** Marks rows whose object could not be deleted, so a later retry finds them. */
  markReleased(rows: readonly GeneratedObjectRow[]): Promise<void>;
  /** Drops the released rows of the keys of `rows`, once their object is gone. */
  removeReleasedOf(rows: readonly GeneratedObjectRow[]): Promise<void>;
}

const refKey = (producer: string, storageKey: string): string => `${producer}\u0000${storageKey}`;

export class InMemoryGeneratedObjectStore implements GeneratedObjectStore {
  readonly #rows = new Map<string, GeneratedObjectRow>();
  readonly #released = new Set<string>();

  static #id(r: GeneratedObjectRow): string {
    return [r.storageKey, r.producer, r.ownerIdariaUserId, r.scope].join('\u0000');
  }

  insert(row: GeneratedObjectRow): Promise<void> {
    const id = InMemoryGeneratedObjectStore.#id(row);
    this.#rows.set(id, plain(row));
    this.#released.delete(id);
    return Promise.resolve();
  }

  select(filter: GeneratedObjectFilter): Promise<GeneratedObjectRow[]> {
    return Promise.resolve(
      [...this.#rows.entries()]
        .map(([id, r]) => (this.#released.has(id) ? { ...r, released: true } : r))
        .filter((r) => matches(r, filter)),
    );
  }

  stillReferenced(rows: readonly GeneratedObjectRow[]): Promise<Set<string>> {
    const selected = new Set(rows.map((r) => InMemoryGeneratedObjectStore.#id(r)));
    const keys = new Set(rows.map((r) => refKey(r.producer, r.storageKey)));
    const kept = new Set<string>();
    for (const [id, r] of this.#rows) {
      const k = refKey(r.producer, r.storageKey);
      if (keys.has(k) && !selected.has(id) && !this.#released.has(id)) kept.add(k);
    }
    return Promise.resolve(kept);
  }

  remove(rows: readonly GeneratedObjectRow[]): Promise<void> {
    for (const r of rows) {
      const id = InMemoryGeneratedObjectStore.#id(r);
      this.#rows.delete(id);
      this.#released.delete(id);
    }
    return Promise.resolve();
  }

  markReleased(rows: readonly GeneratedObjectRow[]): Promise<void> {
    for (const r of rows) {
      const id = InMemoryGeneratedObjectStore.#id(r);
      if (this.#rows.has(id)) this.#released.add(id);
    }
    return Promise.resolve();
  }

  removeReleasedOf(rows: readonly GeneratedObjectRow[]): Promise<void> {
    const keys = new Set(rows.map((r) => refKey(r.producer, r.storageKey)));
    for (const id of [...this.#released]) {
      const r = this.#rows.get(id);
      if (r && keys.has(refKey(r.producer, r.storageKey))) {
        this.#rows.delete(id);
        this.#released.delete(id);
      }
    }
    return Promise.resolve();
  }
}

const plain = (r: GeneratedObjectRow): GeneratedObjectRow => ({
  storageKey: r.storageKey,
  producer: r.producer,
  ownerIdariaUserId: r.ownerIdariaUserId,
  scope: r.scope,
});

function matches(r: GeneratedObjectRow, filter: GeneratedObjectFilter): boolean {
  if ('all' in filter) return true;
  if ('released' in filter) {
    return r.released === true && (filter.producer === undefined || r.producer === filter.producer);
  }
  if ('scope' in filter) {
    return r.scope === filter.scope &&
      (filter.ownerIdariaUserId === undefined || r.ownerIdariaUserId === filter.ownerIdariaUserId);
  }
  return r.ownerIdariaUserId === filter.ownerIdariaUserId;
}

interface DbRow {
  storage_key: string;
  producer: string;
  owner_idaria_user_id: string;
  scope: string;
  released: boolean;
}

const fromDb = (r: DbRow): GeneratedObjectRow => ({
  storageKey: r.storage_key,
  producer: r.producer,
  ownerIdariaUserId: r.owner_idaria_user_id,
  scope: r.scope,
  ...(r.released ? { released: true } : {}),
});

/** Postgres side (migrations 0119, 0163). Does not own the pool; may throw. */
export class PostgresGeneratedObjectStore implements GeneratedObjectStore {
  constructor(private readonly pool: Pool) {}

  async insert(row: GeneratedObjectRow, tx?: Transaction): Promise<void> {
    await (tx?.db ?? this.pool).query(
      `INSERT INTO generated_objects (storage_key, producer, owner_idaria_user_id, scope)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (storage_key, producer, owner_idaria_user_id, scope)
       DO UPDATE SET released_at = NULL WHERE generated_objects.released_at IS NOT NULL`,
      [row.storageKey, row.producer, row.ownerIdariaUserId, row.scope],
    );
  }

  async select(filter: GeneratedObjectFilter, tx?: Transaction): Promise<GeneratedObjectRow[]> {
    const db = tx?.db ?? this.pool;
    const cols = 'storage_key, producer, owner_idaria_user_id, scope, released_at IS NOT NULL AS released';
    if ('all' in filter) {
      return (await db.query<DbRow>(`SELECT ${cols} FROM generated_objects`)).rows.map(fromDb);
    }
    if ('released' in filter) {
      const res = await db.query<DbRow>(
        `SELECT ${cols} FROM generated_objects
          WHERE released_at IS NOT NULL AND ($1::text IS NULL OR producer = $1)`,
        [filter.producer ?? null],
      );
      return res.rows.map(fromDb);
    }
    if ('scope' in filter) {
      const res = await db.query<DbRow>(
        `SELECT ${cols} FROM generated_objects
          WHERE scope = $1 AND ($2::text IS NULL OR owner_idaria_user_id = $2)`,
        [filter.scope, filter.ownerIdariaUserId ?? null],
      );
      return res.rows.map(fromDb);
    }
    const res = await db.query<DbRow>(
      `SELECT ${cols} FROM generated_objects WHERE owner_idaria_user_id = $1`,
      [filter.ownerIdariaUserId],
    );
    return res.rows.map(fromDb);
  }

  async stillReferenced(rows: readonly GeneratedObjectRow[]): Promise<Set<string>> {
    if (rows.length === 0) return new Set();
    const res = await this.pool.query<{ producer: string; storage_key: string }>(
      `WITH sel AS (
         SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])
           AS s(storage_key, producer, owner_idaria_user_id, scope)
       )
       SELECT DISTINCT g.producer, g.storage_key
         FROM generated_objects g
        WHERE (g.producer, g.storage_key) IN (SELECT producer, storage_key FROM sel)
          AND g.released_at IS NULL
          AND (g.storage_key, g.producer, g.owner_idaria_user_id, g.scope) NOT IN (SELECT * FROM sel)`,
      columns(rows),
    );
    return new Set(res.rows.map((r) => refKey(r.producer, r.storage_key)));
  }

  async remove(rows: readonly GeneratedObjectRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.pool.query(
      `DELETE FROM generated_objects g
        USING unnest($1::text[], $2::text[], $3::text[], $4::text[])
          AS s(storage_key, producer, owner_idaria_user_id, scope)
        WHERE g.storage_key = s.storage_key AND g.producer = s.producer
          AND g.owner_idaria_user_id = s.owner_idaria_user_id AND g.scope = s.scope`,
      columns(rows),
    );
  }

  async markReleased(rows: readonly GeneratedObjectRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.pool.query(
      `UPDATE generated_objects g SET released_at = now()
         FROM unnest($1::text[], $2::text[], $3::text[], $4::text[])
           AS s(storage_key, producer, owner_idaria_user_id, scope)
        WHERE g.storage_key = s.storage_key AND g.producer = s.producer
          AND g.owner_idaria_user_id = s.owner_idaria_user_id AND g.scope = s.scope
          AND g.released_at IS NULL`,
      columns(rows),
    );
  }

  async removeReleasedOf(rows: readonly GeneratedObjectRow[]): Promise<void> {
    if (rows.length === 0) return;
    await this.pool.query(
      `DELETE FROM generated_objects g
        USING unnest($1::text[], $2::text[]) AS s(storage_key, producer)
        WHERE g.storage_key = s.storage_key AND g.producer = s.producer
          AND g.released_at IS NOT NULL`,
      [rows.map((r) => r.storageKey), rows.map((r) => r.producer)],
    );
  }
}

function columns(rows: readonly GeneratedObjectRow[]): [string[], string[], string[], string[]] {
  return [
    rows.map((r) => r.storageKey),
    rows.map((r) => r.producer),
    rows.map((r) => r.ownerIdariaUserId),
    rows.map((r) => r.scope),
  ];
}

/** How often the kernel retries the released rows whose object is still pending. */
export const GENERATED_OBJECTS_RETRY_INTERVAL_MS = 15 * 60 * 1000;

/** Result of a release. */
export interface GeneratedObjectRelease {
  /** Objects deleted from their bucket. */
  deleted: number;
  /** Records dropped whose object other chats or people still reference. */
  unreferenced: number;
  /** Objects that should go but could not: producer inactive or delete failed. */
  pending: number;
}

/** The turn the kernel files a record under. */
export interface GeneratedObjectTurn {
  readonly ownerIdariaUserId?: string;
  readonly scope?: string;
}

export interface GeneratedObjectsRegistry extends GeneratedObjectsService {
  /** Objects a release with `filter` would delete or un-reference. */
  count(filter: GeneratedObjectFilter): Promise<{ objects: number; shared: number }>;
  /**
   * Same as `release`, restricted to the rows `only` keeps (#2336: one
   * upload removed from the composer).
   */
  release(
    filter: GeneratedObjectFilter,
    only?: (row: GeneratedObjectRow) => boolean,
  ): Promise<GeneratedObjectRelease>;
  /**
   * The rows a filter selects that no release has marked (#2336: the uploads
   * of one chat); with `tx` read in the caller's step.
   */
  rows(filter: GeneratedObjectFilter, tx?: Transaction): Promise<GeneratedObjectRow[]>;
  /**
   * Retries the released rows of producers that have a deleter (of
   * `producer` only when given). Runs one at a time; a call while one runs
   * waits for it and then runs again. Never throws.
   */
  retryReleased(producer?: string): Promise<GeneratedObjectRelease>;
  /**
   * #2336 (ADR-0310) — file a key under an explicit person and chat, for a
   * kernel route that stores a file outside a turn (a web-chat upload).
   * Throws when the store fails or is not bound yet, so the caller can undo
   * the write: a file without its row would never be deleted.
   */
  recordFor(producer: string, storageKey: string, turn: GeneratedObjectTurn, tx?: Transaction): Promise<void>;
}

export interface GeneratedObjectsRegistryDeps {
  /** Resolved per call: Postgres arrives after the service is provided. */
  store: () => GeneratedObjectStore | undefined;
  currentTurn: () => GeneratedObjectTurn | undefined;
  log?: (msg: string) => void;
}

export function createGeneratedObjectsRegistry(deps: GeneratedObjectsRegistryDeps): GeneratedObjectsRegistry {
  const log = deps.log ?? ((msg: string): void => { console.warn(msg); });
  const deleters = new Map<string, GeneratedObjectDeleter>();
  let retrying: Promise<unknown> = Promise.resolve();

  async function plan(
    filter: GeneratedObjectFilter,
    only?: (row: GeneratedObjectRow) => boolean,
  ): Promise<{
    rows: GeneratedObjectRow[];
    orphans: Map<string, GeneratedObjectRow[]>;
    shared: GeneratedObjectRow[];
  }> {
    const store = deps.store();
    if (!store) return { rows: [], orphans: new Map(), shared: [] };
    const selected = await store.select(filter);
    const rows = only ? selected.filter(only) : selected;
    const kept = await store.stillReferenced(rows);
    const orphans = new Map<string, GeneratedObjectRow[]>();
    const shared: GeneratedObjectRow[] = [];
    for (const row of rows) {
      const k = refKey(row.producer, row.storageKey);
      if (kept.has(k)) shared.push(row);
      else orphans.set(k, [...(orphans.get(k) ?? []), row]);
    }
    return { rows, orphans, shared };
  }

  async function release(
    filter: GeneratedObjectFilter,
    only?: (row: GeneratedObjectRow) => boolean,
  ): Promise<GeneratedObjectRelease> {
    const store = deps.store();
    const result: GeneratedObjectRelease = { deleted: 0, unreferenced: 0, pending: 0 };
    if (!store) return result;
    const { orphans, shared } = await plan(filter, only);
    await store.remove(shared);
    result.unreferenced = new Set(shared.map((r) => refKey(r.producer, r.storageKey))).size;
    const pending: GeneratedObjectRow[] = [];
    const inactive = new Map<string, number>();
    const failed = new Map<string, { n: number; first: string }>();
    for (const rows of orphans.values()) {
      const first = rows[0];
      if (!first) continue;
      const deleter = deleters.get(first.producer);
      if (!deleter) {
        result.pending++;
        pending.push(...rows);
        inactive.set(first.producer, (inactive.get(first.producer) ?? 0) + 1);
        continue;
      }
      try {
        await deleter(first.storageKey);
        await store.remove(rows);
        await store.removeReleasedOf(rows);
        result.deleted++;
      } catch (err) {
        result.pending++;
        pending.push(...rows);
        const f = failed.get(first.producer);
        if (f) f.n++;
        else failed.set(first.producer, { n: 1, first: err instanceof Error ? err.message : String(err) });
      }
    }
    // One line per producer: a bucket that keeps refusing would otherwise log
    // every pending file on every retry run.
    for (const [producer, f] of failed) {
      log(`[generated-objects] delete failed for ${f.n} file(s) producer=${producer}: ${f.first}`);
    }
    for (const [producer, n] of inactive) {
      log(`[generated-objects] ${n} file(s) pending: producer=${producer} has no deleter (not active)`);
    }
    await store.markReleased(pending);
    return result;
  }

  function retryReleased(producer?: string): Promise<GeneratedObjectRelease> {
    const run = retrying.then(async () => {
      const wanted = producer === undefined ? [...deleters.keys()] : [producer];
      const total: GeneratedObjectRelease = { deleted: 0, unreferenced: 0, pending: 0 };
      for (const p of wanted) {
        if (!deleters.has(p)) continue;
        try {
          const r = await release({ released: true, producer: p });
          total.deleted += r.deleted;
          total.unreferenced += r.unreferenced;
          total.pending += r.pending;
          if (r.deleted > 0) log(`[generated-objects] retry deleted ${r.deleted} pending file(s) producer=${p}`);
        } catch (err) {
          log(`[generated-objects] retry failed producer=${p}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return total;
    });
    retrying = run;
    return run;
  }

  return {
    async record(producer, storageKey) {
      const store = deps.store();
      if (!store) return;
      const turn = deps.currentTurn();
      try {
        await store.insert({
          storageKey,
          producer,
          ownerIdariaUserId: turn?.ownerIdariaUserId ?? '',
          scope: turn?.scope ?? '',
        });
      } catch (err) {
        log(`[generated-objects] record failed producer=${producer}: ${err instanceof Error ? err.message : String(err)}`);
      }
    },

    async recordFor(producer, storageKey, turn, tx) {
      const store = deps.store();
      if (!store) throw new Error('[generated-objects] no store bound; the file would never be released');
      await store.insert({
        storageKey,
        producer,
        ownerIdariaUserId: turn.ownerIdariaUserId ?? '',
        scope: turn.scope ?? '',
      }, tx);
    },

    registerDeleter(producer, deleter) {
      if (deleters.has(producer)) {
        throw new Error(`[generated-objects] a deleter for ${producer} is already registered`);
      }
      deleters.set(producer, deleter);
      // The producer can delete again: its files left by earlier releases go now.
      void retryReleased(producer);
      return () => {
        if (deleters.get(producer) === deleter) deleters.delete(producer);
      };
    },

    async count(filter) {
      const { orphans, shared } = await plan(filter);
      return { objects: orphans.size, shared: new Set(shared.map((r) => refKey(r.producer, r.storageKey))).size };
    },

    async rows(filter, tx) {
      const store = deps.store();
      return store ? (await store.select(filter, tx)).filter((r) => r.released !== true) : [];
    },

    release,

    retryReleased,
  };
}

/**
 * ADR-0408 (#2707) — what a plugin gets for `generatedObjects@1`: exactly the
 * members of `GeneratedObjectsService`, with `producer` bound to the plugin's
 * kernel-known id. The kernel's own reads keep the registry (`count`,
 * `release`, `rows`, `recordFor`); a plugin records and deletes its own
 * objects and nobody else's.
 *
 *  - `record` for another producer is dropped and logged (the contract says
 *    `record` never throws);
 *  - `registerDeleter` for another producer throws, so the plugin learns at
 *    activation that its producer id is not its plugin id.
 */
export function generatedObjectsFacade(
  registry: GeneratedObjectsService,
  producer: string,
  log: (msg: string) => void = (msg): void => { console.warn(msg); },
): GeneratedObjectsService {
  return Object.freeze({
    async record(requested: string, storageKey: string): Promise<void> {
      if (requested !== producer) {
        log(`[generated-objects] record refused: plugin ${producer} named producer ${JSON.stringify(requested)}`);
        return;
      }
      await registry.record(producer, storageKey);
    },
    registerDeleter(requested: string, deleter: GeneratedObjectDeleter): () => void {
      if (requested !== producer) {
        throw new Error(
          `[generated-objects] plugin ${producer} may register a deleter only for its own objects, not for ${JSON.stringify(requested)}`,
        );
      }
      return registry.registerDeleter(producer, deleter);
    },
  });
}

/**
 * Publishes `generatedObjects@1`: the kernel's own reads get the registry, a
 * plugin gets {@link generatedObjectsFacade} bound to its kernel-known id.
 */
export function provideGeneratedObjectsService(
  services: ServiceRegistry,
  registry: GeneratedObjectsRegistry,
  log?: (msg: string) => void,
): () => void {
  return services.provide(
    GENERATED_OBJECTS_SERVICE_NAME,
    perCallerService((caller) =>
      caller.pluginId === KERNEL_SERVICE_CALLER.pluginId
        ? registry
        : generatedObjectsFacade(registry, caller.pluginId, log),
    ),
  );
}
