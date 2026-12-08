/**
 * ADR 0426 D2 — `plugin_person_data_declarations` (migration 0149): the
 * person-data declarations of every plugin that ever activated with one.
 *
 * Written at activation, read by the user purge. Rows outlive the uninstall,
 * so the purge reaches the data of a removed plugin with the declaration of
 * the version that wrote it.
 */

import type { Pool } from 'pg';
import {
  personPathForm,
  type PersonIdentityForm,
  type SqlTableDeclaration,
} from '@idaria/plugin-api';

export interface RecordDeclarationInput {
  readonly pluginId: string;
  readonly pluginVersion: string;
  /** Schema the plugin's unqualified names resolve in; null = shared schema. */
  readonly schemaName: string | null;
  readonly ledger: string | null;
  readonly tables: readonly SqlTableDeclaration[];
  readonly personPaths: readonly string[];
}

/** A stored table declaration. */
export interface StoredTableDeclaration {
  readonly pluginId: string;
  readonly table: string;
  readonly schemaName: string | null;
  readonly person: SqlTableDeclaration['person'];
  readonly pluginVersion: string;
  readonly position: number;
  readonly ledger: string | null;
  readonly withdrawn: boolean;
}

/** A stored memory path declaration. */
export interface StoredPathDeclaration {
  readonly pluginId: string;
  readonly template: string;
  readonly form: PersonIdentityForm;
  readonly withdrawn: boolean;
}

export interface StoredDeclarations {
  readonly tables: readonly StoredTableDeclaration[];
  readonly paths: readonly StoredPathDeclaration[];
  /** Plugins whose last activation wrote a declaration the lazy store still
   *  keeps unwritten (no database bound yet, or the write failed). What the
   *  rows above say for them may be older than their code, or missing; the
   *  purge names them (`plugin_data_declarations_pending`). Absent = none. */
  readonly pending?: readonly string[];
}

export interface RecordDeclarationResult {
  readonly written: number;
  readonly withdrawn: number;
  /** The lazy store had no database yet and keeps the write for later
   *  ({@link createLazyPersonDataDeclarationStore}). Nothing is stored yet. */
  readonly deferred?: true;
}

export interface PersonDataDeclarationStore {
  /** Store one plugin version's declaration; mark the rest of the plugin's
   *  rows withdrawn. One transaction. */
  record(input: RecordDeclarationInput): Promise<RecordDeclarationResult>;
  /** Mark every row of the plugin withdrawn (a version that declares nothing). */
  withdrawAll(pluginId: string): Promise<number>;
  /** Every stored declaration, withdrawn ones included, in manifest order. */
  list(): Promise<StoredDeclarations>;
}

interface Row {
  plugin_id: string;
  target_kind: 'table' | 'memory_path';
  target: string;
  schema_name: string | null;
  declaration: unknown;
  plugin_version: string;
  position: number;
  ledger: string | null;
  withdrawn_since: Date | null;
}

const UPSERT = `
  INSERT INTO plugin_person_data_declarations
    (plugin_id, target_kind, target, schema_name, declaration, plugin_version, position, ledger, declared_at, withdrawn_since)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7, $8, now(), NULL)
  ON CONFLICT (plugin_id, target_kind, target) DO UPDATE SET
    schema_name = EXCLUDED.schema_name,
    declaration = EXCLUDED.declaration,
    plugin_version = EXCLUDED.plugin_version,
    position = EXCLUDED.position,
    ledger = EXCLUDED.ledger,
    declared_at = now(),
    withdrawn_since = NULL`;

function isTableDeclaration(value: unknown): value is SqlTableDeclaration['person'] {
  return value === 'none' || (typeof value === 'object' && value !== null && Array.isArray((value as { keys?: unknown }).keys));
}

export function createPersonDataDeclarationStore(pool: Pool): PersonDataDeclarationStore {
  return {
    async record(input) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        let written = 0;
        for (const [position, table] of input.tables.entries()) {
          await client.query(UPSERT, [
            input.pluginId,
            'table',
            table.name,
            input.schemaName,
            JSON.stringify(table.person),
            input.pluginVersion,
            position,
            input.ledger,
          ]);
          written += 1;
        }
        for (const [position, template] of input.personPaths.entries()) {
          await client.query(UPSERT, [
            input.pluginId,
            'memory_path',
            template,
            null,
            JSON.stringify({ form: personPathForm(template) }),
            input.pluginVersion,
            position,
            input.ledger,
          ]);
          written += 1;
        }
        const withdrawn = await client.query(
          `UPDATE plugin_person_data_declarations
              SET withdrawn_since = now()
            WHERE plugin_id = $1 AND withdrawn_since IS NULL
              AND NOT ((target_kind = 'table' AND target = ANY($2::text[]))
                    OR (target_kind = 'memory_path' AND target = ANY($3::text[])))`,
          [input.pluginId, input.tables.map((t) => t.name), [...input.personPaths]],
        );
        await client.query('COMMIT');
        return { written, withdrawn: withdrawn.rowCount ?? 0 };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },

    async withdrawAll(pluginId) {
      const res = await pool.query(
        `UPDATE plugin_person_data_declarations SET withdrawn_since = now()
          WHERE plugin_id = $1 AND withdrawn_since IS NULL`,
        [pluginId],
      );
      return res.rowCount ?? 0;
    },

    async list() {
      const res = await pool.query<Row>(
        `SELECT plugin_id, target_kind, target, schema_name, declaration, plugin_version, position, ledger, withdrawn_since
           FROM plugin_person_data_declarations
          ORDER BY plugin_id, target_kind, position, target`,
      );
      const tables: StoredTableDeclaration[] = [];
      const paths: StoredPathDeclaration[] = [];
      for (const row of res.rows) {
        const withdrawn = row.withdrawn_since !== null;
        if (row.target_kind === 'table' && isTableDeclaration(row.declaration)) {
          tables.push({
            pluginId: row.plugin_id,
            table: row.target,
            schemaName: row.schema_name,
            person: row.declaration,
            pluginVersion: row.plugin_version,
            position: row.position,
            ledger: row.ledger,
            withdrawn,
          });
          continue;
        }
        const form = row.target_kind === 'memory_path' ? personPathForm(row.target) : undefined;
        if (form) paths.push({ pluginId: row.plugin_id, template: row.target, form, withdrawn });
      }
      return { tables, paths };
    },
  };
}

type PendingWrite =
  | { readonly kind: 'record'; readonly input: RecordDeclarationInput }
  | { readonly kind: 'withdrawAll'; readonly pluginId: string };

/**
 * Bound late: `graphPool` is published by a plugin, after the runtimes are
 * built, and plugins that do not need it may activate before it exists. The
 * lazy store cannot tell "not bound yet" from "no database at all", so it does
 * not fail an activation for it. A write without a pool is kept (the latest
 * per plugin) and `record` answers `deferred`; the first call that finds a
 * pool writes the kept ones first — a later activation, or the purge's
 * `list()`, so the purge never reads without them. A kept write that fails
 * stays kept, is logged, is tried again on the next call, and `list()` names
 * its plugin in `pending` so the purge does not read the older rows as
 * complete. Without Postgres ever there are no plugin tables (ADR 0426 D2):
 * the kept writes are never needed and `list()` has no rows.
 */
export function createLazyPersonDataDeclarationStore(
  poolOf: () => Pool | undefined,
  log: (msg: string) => void = (m) => console.warn(m),
): PersonDataDeclarationStore {
  let bound: { pool: Pool; store: PersonDataDeclarationStore } | undefined;
  const pending = new Map<string, PendingWrite>();
  const current = (): PersonDataDeclarationStore | undefined => {
    const pool = poolOf();
    if (!pool) return undefined;
    if (bound?.pool !== pool) bound = { pool, store: createPersonDataDeclarationStore(pool) };
    return bound.store;
  };
  const keep = (pluginId: string, write: PendingWrite): void => {
    pending.delete(pluginId); // re-insert: the latest write goes last
    pending.set(pluginId, write);
  };
  const flush = async (store: PersonDataDeclarationStore): Promise<void> => {
    for (const [pluginId, write] of [...pending.entries()]) {
      try {
        if (write.kind === 'record') await store.record(write.input);
        else await store.withdrawAll(write.pluginId);
        if (pending.get(pluginId) === write) pending.delete(pluginId);
        log(`[person-data] ${pluginId}: deferred person-data declaration written`);
      } catch (err) {
        log(`[person-data] WARN ${pluginId}: deferred person-data declaration still not written: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };
  const bind = async (): Promise<PersonDataDeclarationStore | undefined> => {
    const store = current();
    if (store && pending.size > 0) await flush(store);
    return store;
  };
  return {
    async record(input) {
      const store = await bind();
      if (store) return store.record(input);
      keep(input.pluginId, { kind: 'record', input });
      return { written: 0, withdrawn: 0, deferred: true };
    },
    async withdrawAll(pluginId) {
      const store = await bind();
      if (store) return store.withdrawAll(pluginId);
      keep(pluginId, { kind: 'withdrawAll', pluginId });
      return 0;
    },
    async list() {
      const store = await bind();
      const stored = store ? await store.list() : { tables: [], paths: [] };
      return pending.size > 0 ? { ...stored, pending: [...pending.keys()].sort() } : stored;
    },
  };
}
