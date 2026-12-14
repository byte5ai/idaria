/**
 * ADR 0426 D4/D5 — the plugin layer of a user purge.
 *
 * `plan` resolves the stored declarations (and the kernel's own, for the
 * plugin-owned kernel tables) against the live database and counts the
 * matching rows; the preview shows it, the delete resolves it again
 * (ADR 0120). `execute` runs it as the FIRST layer of the purge, in ONE
 * transaction over every plugin and table, under each plugin's namespace and
 * ledger locks and the migration runner's timeouts. A failing statement rolls
 * the whole layer back and throws {@link PluginDataPurgeError}; the route then
 * stops the purge before any other layer deleted anything (owner decision 4).
 *
 * The pseudonym of `anonymize` is one random value per run, the same in every
 * table, and is written nowhere else: not into the result, the audit row or a
 * log. Errors name the plugin, table and SQLSTATE only, never a value.
 *
 * Object-store files behind `teams_attachments.storage_key` (the kernel's
 * declaration, D5) are collected inside the transaction and deleted after the
 * commit with the rules of ADR 0425 D1: only keys under the Teams attachment
 * prefix, none a kernel row still references. Keys left in place are returned
 * for the audit row.
 */

import type { Pool, PoolClient } from 'pg';

import type { KernelTableDeclaration } from '../platform/kernelPersonData.js';
import { readKeptObjectKeyPrefixes } from '../platform/keptObjectKeyPrefixes.js';
import type { PersonDataDeclarationStore } from '../platform/personDataDeclarationStore.js';
import { TEAMS_CHANNEL_PLUGIN_ID, currentKeyPrefix } from '../platform/teamsAttachmentKeyPrefix.js';
import type { EvidenceIndex } from '../platform/pluginDataMigrationScan.js';
import {
  deleteObjects,
  planObjectKeysPerPlugin,
  type ObjectDeleter,
  type ObjectKeyPlan,
  type ObjectKeyReference,
} from '../platform/pluginDataObjects.js';
import {
  PLUGIN_MIGRATION_LOCK_NS,
  PLUGIN_MIGRATION_LOCK_WAIT_MS,
  PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS,
  PLUGIN_NAMESPACE_LOCK_NS,
  pluginNamespaceLockKey,
  quoteIdentifier as q,
} from '../platform/pluginMigrations.js';
import type { PersonValueSets } from './personIdentityValues.js';
import {
  SHARED_SCHEMA,
  resolvePluginDataReach,
  type FreeTextNote,
  type KnownSqlPlugin,
  type LedgerUnreadable,
  type PluginTableTarget,
  type UndeclaredPlugin,
  type UnreachableTable,
} from './pluginPersonDataCatalog.js';
import {
  anonymizeStatement,
  countStatement,
  deleteStatement,
  newPseudonym,
  uniqueConflictStatement,
  type Statement,
} from './pluginPersonDataSql.js';

/** Budget of one count in a preview; a slower table is reported as not counted. */
export const PLUGIN_PURGE_COUNT_TIMEOUT_MS = 5_000;

/** `code` of the error that stops a purge in its plugin layer. */
export const PLUGIN_DATA_PURGE_FAILED = 'plugin_data_purge_failed';

/** `code` when a lock the plugin layer needs is held elsewhere (a migration,
 *  a plugin data purge, a plugin's own transaction): HTTP 409, try again. */
export const PLUGIN_DATA_BUSY = 'plugin_data_busy';

/** SQLSTATE `lock_not_available`: `lock_timeout` ran out. */
const LOCK_NOT_AVAILABLE = '55P03';
/** SQLSTATE `deadlock_detected`: Postgres broke a lock cycle (PLG-113). */
const DEADLOCK_DETECTED = '40P01';

/**
 * ADR 0426 D5 — besides the kernel references of ADR 0425 D1
 * (`OBJECT_KEY_REFERENCES`), a user purge keeps a file other people's
 * remaining `teams_attachments` rows still name: it deletes single rows, not
 * the table.
 */
export const REMAINING_ROW_REFERENCES: readonly ObjectKeyReference[] = Object.freeze([
  { table: 'teams_attachments', column: 'storage_key' },
]);

export interface PluginTableCount {
  readonly pluginId: string;
  readonly table: string;
  readonly action: 'delete' | 'anonymize';
  /** `null`: the count ran out of its budget (the delete still runs). */
  readonly rows: number | null;
  readonly withdrawn?: boolean;
}

/** A count of the plan that failed. */
export interface PluginCountFailure {
  readonly pluginId: string;
  readonly table: string;
  /** The SQLSTATE class (`57` cancel/timeout, `42` privilege, …); never a value. */
  readonly sqlStateClass: string;
}

export interface PluginDataPlan {
  readonly targets: readonly PluginTableTarget[];
  readonly counts: readonly PluginTableCount[];
  readonly unreachable: readonly UnreachableTable[];
  readonly undeclared: readonly UndeclaredPlugin[];
  readonly freeText: readonly FreeTextNote[];
  /** Counts that failed (`plugin_count_failed`); the delete still runs. */
  readonly countFailures: readonly PluginCountFailure[];
  /** Plugins whose current declaration is not stored yet (the write is kept
   *  or failed, `personDataDeclarationStore.ts`): the plan used what is
   *  stored for them, which may be older or missing
   *  (`plugin_data_declarations_pending`). */
  readonly pendingDeclarations: readonly string[];
  /** Ledgers D6 could not read (`plugin_ledger_unreadable`): those plugins'
   *  migration tables outside every prefix are not in `undeclared`. */
  readonly ledgerUnreadable: readonly LedgerUnreadable[];
  /** The catalog's migration evidence could not be built
   *  (`plugin_evidence_unavailable`): D6 outside the prefix is missing, and
   *  plugin-declared tables outside their prefix are `contested`. */
  readonly evidenceUnavailable: boolean;
}

export interface PluginDataOutcome {
  readonly tables: readonly PluginTableCount[];
  readonly rowsDeleted: number;
  readonly rowsAnonymized: number;
  readonly filesDeleted: number;
  /** How many object files stay (outside the prefix, still referenced, delete
   *  failed). A number: the keys carry chat ids. */
  readonly filesLeft: number;
}

/** The step of the plugin layer that failed. */
export type PluginDataPurgeStep =
  /** Taking a plugin's namespace or ledger lock (`table` names the lock). */
  | 'lock'
  /** Acting as an own-database plugin's migration role (`table` names the role). */
  | 'role'
  /** The transaction itself (`BEGIN`, a `SET LOCAL`, `COMMIT`). */
  | 'transaction'
  /** A declared table's `DELETE` / `UPDATE`. */
  | 'table'
  /** Reading which kernel rows still reference an object key (`table` is that kernel table). */
  | 'object_references';

const PURGE_STEP_WORDING: Readonly<Record<PluginDataPurgeStep, (name: string) => string>> = {
  lock: (name) => `waiting for its ${name}`,
  role: (name) => `acting as its ${name}`,
  transaction: () => 'the transaction',
  table: (name) => `table '${name}'`,
  object_references: (name) => `reading object references in '${name}'`,
};

export class PluginDataPurgeError extends Error {
  public readonly code: typeof PLUGIN_DATA_PURGE_FAILED | typeof PLUGIN_DATA_BUSY;
  constructor(
    public readonly pluginId: string,
    public readonly table: string,
    public readonly sqlState: string,
    public readonly step: PluginDataPurgeStep = 'table',
  ) {
    const busy = sqlState === LOCK_NOT_AVAILABLE || sqlState === DEADLOCK_DETECTED;
    const where = PURGE_STEP_WORDING[step](table);
    super(
      busy
        ? `plugin data of '${pluginId}' is busy (${where}, SQLSTATE ${sqlState}): another operation holds the lock; nothing was deleted, try again`
        : `plugin data of '${pluginId}' could not be purged at ${where} (SQLSTATE ${sqlState}); nothing was deleted`,
    );
    this.name = 'PluginDataPurgeError';
    this.code = busy ? PLUGIN_DATA_BUSY : PLUGIN_DATA_PURGE_FAILED;
  }
}

export interface PluginPersonDataDeps {
  readonly pool: Pool;
  readonly declarations: PersonDataDeclarationStore;
  /** Defaults to `KERNEL_PERSON_DATA_DECLARATIONS`. */
  readonly kernelDeclarations?: Readonly<Record<string, readonly KernelTableDeclaration[]>>;
  /** Plugins of the catalog that declare `permissions.sql`, for D6. */
  readonly knownPlugins?: () => readonly KnownSqlPlugin[];
  /** ADR 0425's evidence of the catalog packages (ledger, migration files),
   *  for D6: tables a plugin's applied migrations create outside every
   *  prefix and its declaration does not cover. Read before the transaction;
   *  the parsed files are cached per path, size and mtime. */
  readonly evidence?: () => Promise<EvidenceIndex>;
  /** The attachment store (`tigrisStore`); resolved per run. */
  readonly objectStore?: () => ObjectDeleter | undefined;
  /** The Teams attachment prefix (ADR 0446: setup field, else `TEAMS_ATTACHMENT_KEY_PREFIX`), read per purge;
   *  the prefixes recorded at an uninstall (`plugin_kept_object_key_prefixes`) apply as well. */
  readonly objectKeyPrefix: string | (() => string);
  readonly log?: (msg: string) => void;
  /** Defaults to `public`; tests run in a schema of their own. */
  readonly sharedSchema?: string;
}

export interface PluginPersonDataLayer {
  plan(sets: PersonValueSets): Promise<PluginDataPlan>;
  execute(plan: PluginDataPlan, sets: PersonValueSets): Promise<PluginDataOutcome>;
}

function sqlStateOf(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : 'XX000';
}

/**
 * Run one statement of a target, as the plugin's migration role when its
 * table lives in the plugin's own schema (ADR 0166: the role owns the tables;
 * the kernel's membership is `SET TRUE, INHERIT FALSE`, so without the role
 * switch every statement is refused with 42501). `RESET ROLE` afterwards, so
 * the next target and the kernel's own reads run as the kernel again.
 */
async function asTargetRole<T extends object>(client: PoolClient, target: PluginTableTarget, statement: Statement) {
  if (target.actAs) await client.query(`SET LOCAL ROLE ${q(target.actAs)}`);
  const res = await client.query<T>(statement.text, statement.values);
  if (target.actAs) await client.query('RESET ROLE');
  return res;
}

/** A read of the plan inside a savepoint: a failure (a timeout, a privilege)
 *  is reported, never fatal, and the role switch is undone with it. */
async function readInSavepoint<T extends object>(
  client: PoolClient,
  target: PluginTableTarget,
  statement: Statement,
): Promise<{ rows: T[] } | { sqlState: string }> {
  await client.query('SAVEPOINT plugin_purge_count');
  try {
    const res = await asTargetRole<T>(client, target, statement);
    await client.query('RELEASE SAVEPOINT plugin_purge_count');
    return { rows: res.rows };
  } catch (err) {
    await client.query('ROLLBACK TO SAVEPOINT plugin_purge_count');
    await client.query('RESET ROLE');
    return { sqlState: sqlStateOf(err) };
  }
}

/** The kernel holds the migration role of an own-database plugin without
 *  INHERIT (`blueprintDatabase.ts`); the grant is repeated as ADR 0425's purge
 *  does, so a membership revoked by hand fails here with 42501 and a name. */
async function grantTargetRoles(client: PoolClient, targets: readonly PluginTableTarget[]): Promise<void> {
  const roles = new Map<string, string>();
  for (const t of targets) if (t.actAs) roles.set(t.actAs, t.pluginId);
  for (const [role, pluginId] of [...roles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    try {
      await client.query(`GRANT ${q(role)} TO CURRENT_USER WITH SET TRUE, INHERIT FALSE`);
    } catch (err) {
      throw new PluginDataPurgeError(pluginId, `migration role ${role}`, sqlStateOf(err), 'role');
    }
  }
}

/** Namespace lock, then ledger lock, per plugin in id order (ADR 0425 D3,
 *  the keys of `pluginMigrations.ts`). Several plugins' locks in one
 *  transaction, always in id order: two purges wait for each other. A ledger
 *  name two plugins share could form a cycle with another path; the
 *  `lock_timeout` set before (or the deadlock detector) ends it, and the purge
 *  answers `plugin_data_busy` (ADR 0426 D4). */
async function takeLocks(client: PoolClient, targets: readonly PluginTableTarget[]): Promise<void> {
  const ledgers = new Map<string, string | null>();
  for (const t of targets) if (!ledgers.get(t.pluginId)) ledgers.set(t.pluginId, t.ledger);
  for (const pluginId of [...ledgers.keys()].sort()) {
    try {
      await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)', [
        PLUGIN_NAMESPACE_LOCK_NS,
        pluginNamespaceLockKey(pluginId),
      ]);
    } catch (err) {
      throw new PluginDataPurgeError(pluginId, 'namespace lock', sqlStateOf(err), 'lock');
    }
    const ledger = ledgers.get(pluginId);
    if (!ledger) continue;
    try {
      await client.query('SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)', [PLUGIN_MIGRATION_LOCK_NS, ledger]);
    } catch (err) {
      throw new PluginDataPurgeError(pluginId, 'ledger lock', sqlStateOf(err), 'lock');
    }
  }
}

const sqlStateClass = (sqlState: string): string => sqlState.slice(0, 2);

/** The matching rows of a target; `null` (and a failure) when the count failed. */
async function countRows(
  client: PoolClient,
  target: PluginTableTarget,
  sets: PersonValueSets,
  failure: (sqlState: string) => void,
): Promise<number | null> {
  const statement = countStatement(target, target.person, sets);
  if (!statement) return 0;
  const result = await readInSavepoint<{ n: number }>(client, target, statement);
  if ('sqlState' in result) {
    failure(result.sqlState);
    return null;
  }
  return result.rows[0]?.n ?? 0;
}

/** Whether two of this run's rows would collide on a unique index once they
 *  carry the same pseudonym (ADR 0426 D1). A check that fails (a timeout, a
 *  privilege) answers `failed`: the table is then not run, because a collision
 *  nobody ruled out would fail the statement with 23505 and roll back the
 *  whole plugin layer, every other plugin's table with it. */
async function uniqueConflict(
  client: PoolClient,
  target: PluginTableTarget,
  sets: PersonValueSets,
): Promise<'clear' | 'conflict' | 'failed'> {
  for (const risk of target.uniqueChecks) {
    const statement = uniqueConflictStatement(target, target.person, sets, risk);
    if (!statement) continue;
    const result = await readInSavepoint<{ conflict: boolean }>(client, target, statement);
    if ('sqlState' in result) return 'failed';
    if (result.rows[0]?.conflict === true) return 'conflict';
  }
  return 'clear';
}

const UNIQUE_CHECK_UNREACHABLE = {
  conflict: 'set_unique_conflict',
  failed: 'unique_check_failed',
} as const;

/** The catalog's migration evidence, or `unavailable` when reading it failed:
 *  a warning-only input must not fail the erasure (D4). */
async function readEvidence(
  deps: PluginPersonDataDeps,
  log: (msg: string) => void,
): Promise<{ evidence?: EvidenceIndex; unavailable: boolean }> {
  if (!deps.evidence) return { unavailable: false };
  try {
    return { evidence: await deps.evidence(), unavailable: false };
  } catch (err) {
    // Package paths and fs errors only: no person value can be in it.
    const reason = err instanceof Error ? err.message : String(err);
    log(`[memory-purge] WARN the plugins' migration evidence could not be read (${reason}); planning without it`);
    return { unavailable: true };
  }
}

export function createPluginPersonDataLayer(deps: PluginPersonDataDeps): PluginPersonDataLayer {
  const log = deps.log ?? ((m: string) => console.log(m));

  return {
    async plan(sets) {
      // File I/O (the packages' migration files) before the transaction.
      const { evidence, unavailable: evidenceUnavailable } = await readEvidence(deps, log);
      const stored = await deps.declarations.list();
      const client = await deps.pool.connect();
      try {
        await client.query('BEGIN READ ONLY');
        await client.query(`SET LOCAL statement_timeout = '${String(PLUGIN_PURGE_COUNT_TIMEOUT_MS)}ms'`);
        const reach = await resolvePluginDataReach(client, {
          stored,
          ...(evidence ? { evidence } : {}),
          ...(evidenceUnavailable ? { evidenceUnavailable } : {}),
          ...(deps.kernelDeclarations ? { kernel: deps.kernelDeclarations } : {}),
          ...(deps.knownPlugins ? { knownPlugins: deps.knownPlugins() } : {}),
          ...(deps.sharedSchema ? { sharedSchema: deps.sharedSchema } : {}),
        });
        const counts: PluginTableCount[] = [];
        const targets: PluginTableTarget[] = [];
        const unreachable: UnreachableTable[] = [...reach.unreachable];
        const countFailures: PluginCountFailure[] = [];
        for (const target of reach.targets) {
          const unique = await uniqueConflict(client, target, sets);
          if (unique !== 'clear') {
            unreachable.push({ pluginId: target.pluginId, table: target.table, reason: UNIQUE_CHECK_UNREACHABLE[unique] });
            continue;
          }
          const failure = (sqlState: string): void => {
            countFailures.push({ pluginId: target.pluginId, table: target.table, sqlStateClass: sqlStateClass(sqlState) });
          };
          targets.push(target);
          counts.push({
            pluginId: target.pluginId,
            table: target.table,
            action: target.person.action,
            rows: await countRows(client, target, sets, failure),
            ...(target.withdrawn ? { withdrawn: true } : {}),
          });
        }
        await client.query('COMMIT');
        for (const u of reach.ledgerUnreadable) {
          log(`[memory-purge] WARN ledger of ${u.pluginId} not read (SQLSTATE class ${u.sqlStateClass}); its tables outside the prefix are not named`);
        }
        return {
          ...reach,
          targets,
          unreachable,
          counts,
          countFailures,
          pendingDeclarations: stored.pending ?? [],
          evidenceUnavailable,
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    },

    async execute(plan, sets) {
      const pseudonym = newPseudonym();
      const client = await deps.pool.connect();
      const tables: PluginTableCount[] = [];
      // #2727 — per plugin: a key is judged against its own plugin's prefixes.
      const objectKeys = new Map<string, string[]>();
      let rowsDeleted = 0;
      let rowsAnonymized = 0;
      let split: ObjectKeyPlan;
      try {
        await client.query('BEGIN');
        await client.query(`SET LOCAL lock_timeout = '${String(PLUGIN_MIGRATION_LOCK_WAIT_MS)}ms'`);
        await client.query(`SET LOCAL statement_timeout = '${String(PLUGIN_MIGRATION_STATEMENT_TIMEOUT_MS)}ms'`);
        await takeLocks(client, plan.targets);
        await grantTargetRoles(client, plan.targets);
        for (const target of plan.targets) {
          const action = target.person.action;
          const statement =
            action === 'delete'
              ? deleteStatement(target, target.person, sets, target.objectKeyColumn)
              : anonymizeStatement(target, target.person, sets, pseudonym);
          let rows = 0;
          if (statement) {
            try {
              const res = await asTargetRole<{ object_key?: string | null }>(client, target, statement);
              rows = res.rowCount ?? 0;
              if (target.objectKeyColumn) {
                const keys = objectKeys.get(target.pluginId) ?? [];
                for (const row of res.rows) if (row.object_key) keys.push(row.object_key);
                objectKeys.set(target.pluginId, keys);
              }
            } catch (err) {
              throw new PluginDataPurgeError(target.pluginId, target.table, sqlStateOf(err));
            }
          }
          if (action === 'delete') rowsDeleted += rows;
          else rowsAnonymized += rows;
          tables.push({ pluginId: target.pluginId, table: target.table, action, rows });
        }
        // ADR 0425 D1's rules, after the deletes: a remaining row is someone else's.
        // ADR 0446 — under the current prefix or one recorded for the same
        // plugin (#2727: never another plugin's recorded prefix).
        const schema = deps.sharedSchema ?? SHARED_SCHEMA;
        split = await planObjectKeysPerPlugin(client, objectKeys, {
          // The configured prefix is the Teams attachment prefix (ADR 0446).
          currentPrefix: (pluginId) =>
            pluginId === TEAMS_CHANNEL_PLUGIN_ID ? currentKeyPrefix(deps.objectKeyPrefix) : undefined,
          keptPrefixes: async (pluginId) => {
            try {
              return await readKeptObjectKeyPrefixes(client, pluginId, schema);
            } catch (err) {
              throw new PluginDataPurgeError('kernel', 'plugin_kept_object_key_prefixes', sqlStateOf(err), 'object_references');
            }
          },
          schema,
          extraReferences: REMAINING_ROW_REFERENCES,
          wrapError: (table, err) => new PluginDataPurgeError('kernel', table, sqlStateOf(err), 'object_references'),
        });
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        if (err instanceof PluginDataPurgeError) throw err;
        // BEGIN, a SET LOCAL or COMMIT itself: name the layer, not a table.
        throw new PluginDataPurgeError('kernel', 'transaction', sqlStateOf(err), 'transaction');
      } finally {
        client.release();
      }
      const objects = await deleteObjects(deps.objectStore?.(), split, log, '[memory-purge]');
      return {
        tables,
        rowsDeleted,
        rowsAnonymized,
        filesDeleted: objects.outcome.deleted,
        // A count: the keys carry chat ids.
        filesLeft: objects.keysLeft.length,
      };
    },
  };
}
