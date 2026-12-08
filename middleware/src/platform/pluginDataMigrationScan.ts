/**
 * #2574 (ADR 0425, R1) — evidence that a relation belongs to a plugin.
 *
 * A relation is attributed to a plugin by what the plugin's package says, not
 * by its name: the ledger its manifest names (`permissions.sql.ledger`) and
 * the relations its migration files create. This module reads the second.
 *
 * The reader is deliberately small and tolerant. It strips comments, finds
 * `CREATE [UNLOGGED|TEMP] TABLE | [MATERIALIZED] VIEW | SEQUENCE
 * [IF NOT EXISTS] [schema.]name` and folds the name the way Postgres does.
 * A file it cannot read with confidence (an unterminated comment or quoted
 * identifier, a `CREATE TABLE` followed by something that is not a name, a
 * JS migration) contributes NOTHING and yields a warning: attributing too
 * little keeps data, attributing too much would delete someone else's.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { DEFAULT_MIGRATIONS_DIR } from './pluginSqlGrants.js';
import type { PluginCatalog, PluginCatalogEntry } from '../plugins/manifestLoader.js';

/** The shared schema the kernel and pool-based plugins write to. */
export const SHARED_SCHEMA = 'public';

/** A migration file larger than this is not read (a warning instead). */
const MAX_MIGRATION_FILE_BYTES = 1_000_000;
const MIGRATION_EXTENSIONS = ['.sql', '.js', '.mjs'] as const;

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

/** What one plugin's package says it owns. */
export interface PluginEvidence {
  /** `permissions.sql.ledger`, when the manifest declares one. */
  readonly ledger: string | null;
  /** Relations (shared schema) the migration files create, lower-cased. */
  readonly created: ReadonlySet<string>;
  readonly warnings: readonly MigrationScanWarning[];
}

/** Evidence for every plugin in the catalog, keyed by id. */
export type EvidenceIndex = ReadonlyMap<string, PluginEvidence>;

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const CREATE_RE = new RegExp(
  String.raw`\bCREATE\s+(?:OR\s+REPLACE\s+)?(?:(?:GLOBAL|LOCAL)\s+)?(?:(?:TEMPORARY|TEMP|UNLOGGED)\s+)?` +
    String.raw`(TABLE|MATERIALIZED\s+VIEW|VIEW|SEQUENCE|RECURSIVE\s+VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?`,
  'gi',
);
const NAME_RE = new RegExp(String.raw`^(${IDENT})(?:\s*\.\s*(${IDENT}))?`);

/** Postgres' folding: a quoted identifier keeps its case, a bare one is lowered. */
function foldIdentifier(raw: string): string {
  if (raw.startsWith('"')) return raw.slice(1, -1).replace(/""/g, '"');
  return raw.toLowerCase();
}

/**
 * Remove `--` and `/* … *\/` comments, keeping string literals and quoted
 * identifiers intact. Returns null when a comment, literal or quoted
 * identifier never ends — the file is then not read with confidence.
 */
export function stripSqlComments(sql: string): string | null {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end;
      continue;
    }
    if (ch === '/' && next === '*') {
      let depth = 1;
      let j = i + 2;
      while (j < sql.length && depth > 0) {
        if (sql[j] === '/' && sql[j + 1] === '*') { depth += 1; j += 2; continue; }
        if (sql[j] === '*' && sql[j + 1] === '/') { depth -= 1; j += 2; continue; }
        j += 1;
      }
      if (depth > 0) return null;
      out += ' ';
      i = j;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      for (;;) {
        if (j >= sql.length) return null;
        if (sql[j] === ch) {
          if (sql[j + 1] === ch) { j += 2; continue; }
          break;
        }
        j += 1;
      }
      out += sql.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

/**
 * The shared-schema relations one SQL text creates, or null when the text is
 * not read with confidence. A name qualified with another schema (an
 * archetype plugin's own schema) is not a shared-schema relation and is left
 * out; that schema is attributed as a whole.
 */
export function createdRelationsOf(sql: string): Set<string> | null {
  const text = stripSqlComments(sql);
  if (text === null) return null;
  const names = new Set<string>();
  CREATE_RE.lastIndex = 0;
  for (let match = CREATE_RE.exec(text); match !== null; match = CREATE_RE.exec(text)) {
    const rest = text.slice(match.index + match[0].length);
    const name = NAME_RE.exec(rest);
    if (!name || !name[1]) return null;
    const first = foldIdentifier(name[1]);
    if (name[2] === undefined) {
      names.add(first);
    } else if (first === SHARED_SCHEMA) {
      names.add(foldIdentifier(name[2]));
    }
  }
  return names;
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

async function scanFile(dir: string, file: string): Promise<{ names: Set<string> } | MigrationScanWarning> {
  if (!file.endsWith('.sql')) return { code: 'migration_not_sql', file };
  try {
    const info = await stat(path.join(dir, file));
    if (info.size > MAX_MIGRATION_FILE_BYTES) return { code: 'migration_too_large', file };
    const names = createdRelationsOf(await readFile(path.join(dir, file), 'utf8'));
    return names === null ? { code: 'migration_unparsed', file } : { names };
  } catch {
    return { code: 'migration_unparsed', file };
  }
}

/** Evidence of one catalog entry: its ledger and what its migrations create. */
export async function evidenceOf(entry: PluginCatalogEntry): Promise<PluginEvidence> {
  const sql = entry.plugin.permissions_summary.sql;
  if (!sql) return { ledger: null, created: new Set(), warnings: [] };
  const root = packageRootOf(entry);
  const dir = root ? migrationsDirOf(root, sql.migrations ?? DEFAULT_MIGRATIONS_DIR) : undefined;
  if (!dir) return { ledger: sql.ledger, created: new Set(), warnings: [{ code: 'migrations_unreadable' }] };
  let files: string[];
  try {
    files = (await readdir(dir)).filter((f) => MIGRATION_EXTENSIONS.some((ext) => f.endsWith(ext))).sort();
  } catch {
    return { ledger: sql.ledger, created: new Set(), warnings: [{ code: 'migrations_unreadable' }] };
  }
  const created = new Set<string>();
  const warnings: MigrationScanWarning[] = [];
  for (const file of files) {
    const result = await scanFile(dir, file);
    if ('code' in result) {
      warnings.push(result);
      continue;
    }
    for (const name of result.names) created.add(name);
  }
  return { ledger: sql.ledger, created, warnings };
}

/** Evidence for every plugin the catalog knows. */
export async function buildEvidenceIndex(catalog: Pick<PluginCatalog, 'list'>): Promise<EvidenceIndex> {
  const index = new Map<string, PluginEvidence>();
  for (const entry of catalog.list()) {
    index.set(entry.plugin.id, await evidenceOf(entry));
  }
  return index;
}

/** Every name a plugin's evidence names: its ledger and its created relations. */
export function namesOf(evidence: PluginEvidence | undefined): ReadonlySet<string> {
  if (!evidence) return new Set();
  const names = new Set(evidence.created);
  if (evidence.ledger) names.add(evidence.ledger);
  return names;
}
