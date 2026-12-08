/**
 * #2574 (ADR 0425, R1 rule b) — evidence that a relation belongs to a plugin:
 * the ledger its manifest names and the relations its migration files create.
 *
 * The reader is deliberately small and fails closed. Before matching it masks
 * comments, string literals (`'…'`, `E'…'`) and dollar-quoted bodies, so a
 * `CREATE TABLE` inside a function body or an `EXECUTE` string is not read.
 * It then finds `CREATE [UNLOGGED] TABLE | [MATERIALIZED] VIEW | SEQUENCE
 * [IF NOT EXISTS] [schema.]name` and folds the name the way Postgres does.
 * `TEMP` relations are ignored. A file it cannot read with confidence (an
 * unterminated comment, literal or quoted identifier, a name followed by
 * something that is not a boundary, any mention of `search_path`, a JS
 * migration) contributes NOTHING and yields a warning: attributing too
 * little keeps data, attributing too much would delete someone else's.
 *
 * Whether a file's names count for a purge is decided later, inside the
 * purge's transaction, from the files the plugin's own ledger records as
 * applied (`pluginDataInventory.ts`).
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { ownsItsDatabase } from './archetypeDatabase.js';
import { DEFAULT_MIGRATIONS_DIR } from './pluginSqlGrants.js';
import type { PluginCatalog, PluginCatalogEntry } from '../plugins/manifestLoader.js';

/** The shared schema the kernel and pool-based plugins write to. */
export const SHARED_SCHEMA = 'public';

/** A migration file larger than this is not read (a warning instead). */
const MAX_MIGRATION_FILE_BYTES = 1_000_000;
const MIGRATION_EXTENSIONS = ['.sql', '.js', '.mjs'] as const;
const MAX_CACHED_FILES = 2_000;

export type MigrationScanWarningCode =
  | 'migrations_unreadable'
  | 'migration_unparsed'
  | 'migration_not_sql'
  | 'migration_too_large';

export interface MigrationScanWarning {
  readonly code: MigrationScanWarningCode;
  /** File name inside the migrations directory; absent for the directory. */
  readonly file?: string;
}

/** What one migration file creates. */
export interface FileScan {
  /** Names without a schema: the shared schema, unless the plugin owns its database. */
  readonly unqualified: ReadonlySet<string>;
  /** Names written `public.<name>`. */
  readonly publicQualified: ReadonlySet<string>;
}

/** What one plugin's package says it owns. */
export interface PluginEvidence {
  /** `permissions.sql.ledger`, when the manifest declares one. */
  readonly ledger: string | null;
  /** Parsed `.sql` files, by file name (the ledger's `filename`). */
  readonly files: ReadonlyMap<string, FileScan>;
  /** An archetype plugin with its own schema: its unqualified names live
   *  there, and the schema is dropped whole. */
  readonly ownsDatabase: boolean;
  readonly warnings: readonly MigrationScanWarning[];
}

/** Evidence for every plugin in the catalog, keyed by id. */
export type EvidenceIndex = ReadonlyMap<string, PluginEvidence>;

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const CREATE_RE = new RegExp(
  String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:GLOBAL|LOCAL)\s+)?(?:(TEMPORARY|TEMP|UNLOGGED)\s+)?(?:RECURSIVE\s+)?` +
    String.raw`(?:TABLE|MATERIALIZED\s+VIEW|VIEW|SEQUENCE)\s+(?:IF\s+NOT\s+EXISTS\s+)?`,
  'gi',
);
const NAME_RE = new RegExp(String.raw`^(${IDENT})(?:\s*\.\s*(${IDENT}))?`);
/** A character that may not follow a name: it would continue an identifier. */
const NOT_A_BOUNDARY = /[A-Za-z0-9_$"\u0080-￿]/;
const IDENT_CHAR = /[A-Za-z0-9_$\u0080-￿]/;
const DOLLAR_TAG = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/;

/** Postgres' folding: a quoted identifier keeps its case, a bare one is lowered. */
function foldIdentifier(raw: string): string {
  if (raw.startsWith('"')) return raw.slice(1, -1).replace(/""/g, '"');
  return raw.toLowerCase();
}

/** End index (exclusive) of a quoted run opening at `i`, or -1 when it never ends. */
function quotedEnd(sql: string, i: number, quote: string, backslashEscapes: boolean): number {
  let j = i + 1;
  while (j < sql.length) {
    const c = sql[j];
    if (backslashEscapes && c === '\\') {
      j += 2;
      continue;
    }
    if (c === quote) {
      if (sql[j + 1] === quote) {
        j += 2;
        continue;
      }
      return j + 1;
    }
    j += 1;
  }
  return -1;
}

function blockCommentEnd(sql: string, i: number): number {
  let depth = 1;
  let j = i + 2;
  while (j < sql.length && depth > 0) {
    if (sql[j] === '/' && sql[j + 1] === '*') {
      depth += 1;
      j += 2;
    } else if (sql[j] === '*' && sql[j + 1] === '/') {
      depth -= 1;
      j += 2;
    } else {
      j += 1;
    }
  }
  return depth > 0 ? -1 : j;
}

/** Where the masked run starting at `i` ends; undefined when none starts there. */
function maskedRunEnd(sql: string, i: number): number | undefined {
  const ch = sql[i] ?? '';
  const next = sql[i + 1];
  const prevIsIdent = i > 0 && IDENT_CHAR.test(sql[i - 1] ?? '');
  if (ch === '-' && next === '-') {
    const nl = sql.indexOf('\n', i);
    return nl === -1 ? sql.length : nl;
  }
  if (ch === '/' && next === '*') return blockCommentEnd(sql, i);
  if ((ch === 'E' || ch === 'e') && next === "'" && !prevIsIdent) return quotedEnd(sql, i + 1, "'", true);
  if (ch === "'") return quotedEnd(sql, i, "'", false);
  if (ch === '$' && !prevIsIdent) {
    const tag = DOLLAR_TAG.exec(sql.slice(i))?.[0];
    if (!tag) return undefined;
    const close = sql.indexOf(tag, i + tag.length);
    return close === -1 ? -1 : close + tag.length;
  }
  return undefined;
}

/**
 * Replace comments, string literals and dollar-quoted bodies with a blank,
 * keeping quoted identifiers. Null when any of them never ends.
 */
export function maskSql(sql: string): string | null {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    if (sql[i] === '"') {
      const close = quotedEnd(sql, i, '"', false);
      if (close === -1) return null;
      out += sql.slice(i, close);
      i = close;
      continue;
    }
    const end = maskedRunEnd(sql, i);
    if (end === undefined) {
      out += sql[i];
      i += 1;
      continue;
    }
    if (end === -1) return null;
    out += ' ';
    i = end;
  }
  return out;
}

/** What one SQL text creates, or null when it is not read with confidence. */
export function scanMigrationSql(sql: string): FileScan | null {
  // A file that moves the search path can put an unqualified name anywhere.
  if (/search_path/i.test(sql)) return null;
  const text = maskSql(sql);
  if (text === null) return null;
  const unqualified = new Set<string>();
  const publicQualified = new Set<string>();
  CREATE_RE.lastIndex = 0;
  for (let match = CREATE_RE.exec(text); match !== null; match = CREATE_RE.exec(text)) {
    const rest = text.slice(match.index + match[0].length);
    const name = NAME_RE.exec(rest);
    if (!name || !name[1]) return null;
    const after = rest[name[0].length];
    if (after !== undefined && NOT_A_BOUNDARY.test(after)) return null;
    if (/^TEMP/i.test(match[1] ?? '')) continue;
    const first = foldIdentifier(name[1]);
    if (name[2] === undefined) {
      unqualified.add(first);
    } else if (first === SHARED_SCHEMA) {
      publicQualified.add(foldIdentifier(name[2]));
    }
  }
  return { unqualified, publicQualified };
}

/** `<package root>` of a catalog entry that came from a package (its
 *  `manifest.yaml`). An example manifest (`*.manifest.yaml`) has none. */
export function packageRootOf(entry: Pick<PluginCatalogEntry, 'source_path'>): string | undefined {
  return path.basename(entry.source_path) === 'manifest.yaml' ? path.dirname(entry.source_path) : undefined;
}

/** The migrations directory, contained in the package root, or undefined. */
function migrationsDirOf(root: string, relative: string): string | undefined {
  const resolvedRoot = path.resolve(root);
  const dir = path.resolve(resolvedRoot, relative);
  return dir === resolvedRoot || dir.startsWith(resolvedRoot + path.sep) ? dir : undefined;
}

type FileOutcome = { readonly scan: FileScan } | MigrationScanWarning;

/** Parsed files by absolute path, valid while size and mtime are unchanged. */
const fileCache = new Map<string, { mtimeMs: number; size: number; outcome: FileOutcome }>();

async function scanFile(dir: string, file: string): Promise<FileOutcome> {
  if (!file.endsWith('.sql')) return { code: 'migration_not_sql', file };
  const full = path.join(dir, file);
  try {
    const info = await stat(full);
    const cached = fileCache.get(full);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) return cached.outcome;
    let outcome: FileOutcome;
    if (info.size > MAX_MIGRATION_FILE_BYTES) {
      outcome = { code: 'migration_too_large', file };
    } else {
      const scan = scanMigrationSql(await readFile(full, 'utf8'));
      outcome = scan === null ? { code: 'migration_unparsed', file } : { scan };
    }
    if (fileCache.size >= MAX_CACHED_FILES) fileCache.clear();
    fileCache.set(full, { mtimeMs: info.mtimeMs, size: info.size, outcome });
    return outcome;
  } catch {
    return { code: 'migration_unparsed', file };
  }
}

/** Evidence of one catalog entry: its ledger and what its migration files create. */
export async function evidenceOf(entry: PluginCatalogEntry): Promise<PluginEvidence> {
  const ownsDatabase = ownsItsDatabase(entry.plugin);
  const sql = entry.plugin.permissions_summary.sql;
  if (!sql) return { ledger: null, files: new Map(), ownsDatabase, warnings: [] };
  const unreadable: PluginEvidence = {
    ledger: sql.ledger,
    files: new Map(),
    ownsDatabase,
    warnings: [{ code: 'migrations_unreadable' }],
  };
  const root = packageRootOf(entry);
  const dir = root ? migrationsDirOf(root, sql.migrations ?? DEFAULT_MIGRATIONS_DIR) : undefined;
  if (!dir) return unreadable;
  let names: string[];
  try {
    names = (await readdir(dir)).filter((f) => MIGRATION_EXTENSIONS.some((ext) => f.endsWith(ext))).sort();
  } catch {
    return unreadable;
  }
  const files = new Map<string, FileScan>();
  const warnings: MigrationScanWarning[] = [];
  for (const file of names) {
    const outcome = await scanFile(dir, file);
    if ('code' in outcome) warnings.push(outcome);
    else files.set(file, outcome.scan);
  }
  return { ledger: sql.ledger, files, ownsDatabase, warnings };
}

/** Evidence for every plugin the catalog knows. */
export async function buildEvidenceIndex(catalog: Pick<PluginCatalog, 'list'>): Promise<EvidenceIndex> {
  const index = new Map<string, PluginEvidence>();
  for (const entry of catalog.list()) {
    index.set(entry.plugin.id, await evidenceOf(entry));
  }
  return index;
}

/**
 * The shared-schema relations the given files create (all files when
 * `onlyFiles` is absent). For a plugin that owns its database only names
 * written `public.<name>` count: its unqualified names live in its schema.
 */
export function createdBy(evidence: PluginEvidence | undefined, onlyFiles?: ReadonlySet<string>): Set<string> {
  const names = new Set<string>();
  if (!evidence) return names;
  for (const [file, scan] of evidence.files) {
    if (onlyFiles && !onlyFiles.has(file)) continue;
    if (!evidence.ownsDatabase) for (const n of scan.unqualified) names.add(n);
    for (const n of scan.publicQualified) names.add(n);
  }
  return names;
}

/** Every name a plugin's package names (all files and the ledger): what
 *  another plugin cannot take. */
export function namesOf(evidence: PluginEvidence | undefined): ReadonlySet<string> {
  const names = createdBy(evidence);
  if (evidence?.ledger) names.add(evidence.ledger);
  return names;
}

/** Whether a migration file of the package could not be read (or there is
 *  no package to read). */
export function hasUnreadableMigrations(evidence: PluginEvidence | undefined): boolean {
  return evidence === undefined || evidence.warnings.length > 0;
}
