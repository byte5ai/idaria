// ===========================================================================
// PluginSourceConfigStore — admin-managed, persistent source configuration.
// ---------------------------------------------------------------------------
// The set of plugin sources Core pulls from is RUNTIME config, managed via
// the admin UI (not an immutable env var). The non-secret view (name + url)
// lives in the platform_settings KV (Postgres); bearer tokens are secrets and
// live in the encrypted SecretVault under a synthetic owner namespace — never
// in plaintext jsonb, never returned in a listing.
//
// On first boot the store is seeded: from `PLUGIN_SOURCES` if the administrator set
// it (`'[]'` = no source), otherwise with the public default
// `registry.idaria.ai`. After seeding the list is fully admin-editable and the env
// var is no longer consulted — a list the admin emptied stays empty (#1483).
//
// Backend-agnostic: the same logic runs against Postgres (PlatformSettingsStore
// structurally satisfies `PluginSourceSettingsKV`) or an in-memory KV for DB-less
// boots and tests.
// ===========================================================================

import { randomUUID } from 'node:crypto';

import type { PluginSourceConfigEntry } from '../api/plugin-source-v1.js';
import type { SecretVault } from '../secrets/vault.js';
import { CommitOutcomeUnknownError, type RunInTransaction, type Transaction } from '../platform/transaction.js';
import { createKeyedMutex } from '../platform/keyedMutex.js';
import { runStep } from '../platform/optionalTransaction.js';

/** Public default source seeded when nothing else is configured. */
export const DEFAULT_PLUGIN_SOURCE: { name: string; url: string } = {
  name: 'idaria-public',
  url: 'https://registry.idaria.ai',
};

/** Synthetic SecretVault owner namespace for source bearer tokens. Not a
 *  real agent id, so it never surfaces in any per-agent secret listing.
 *  Frozen name: it keys the stored tokens of private sources, and renaming it
 *  would cut every updated instance off them. */
export const PLUGIN_SOURCE_VAULT_OWNER = '__registries__';

/** platform_settings key holding the non-secret source list. */
export const SETTING_PLUGIN_SOURCE_LIST = 'plugin_source.list';

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** A stored list row: the public view plus where its token sits in the vault. */
interface StoredPluginSourceRow extends StoredPluginSource {
  /**
   * Vault key of the token; absent: the token sits under the source's name
   * (rows written before tokens had keys of their own). Every stored token
   * gets a key of its own, so the list names either the old token or the new
   * one and a refused change never overwrites or deletes a token in use.
   * Not a secret, but internal: it stays out of listings and audit rows.
   */
  token_ref?: string;
}

function tokenKey(row: StoredPluginSourceRow): string {
  return row.token_ref ?? row.name;
}

/** A vault key no source name can equal (`:` is not a name character). */
function newTokenKey(name: string): string {
  return `${name}:${randomUUID()}`;
}

function publicView(row: StoredPluginSourceRow): StoredPluginSource {
  return { name: row.name, url: row.url, has_token: row.has_token };
}

/** Persisted, non-secret view of a configured source. */
export interface StoredPluginSource {
  name: string;
  url: string;
  /** True iff a bearer token is stored in the vault for this source. */
  has_token: boolean;
}

/** Minimal KV the store needs. `PlatformSettingsStore` satisfies this. */
export interface PluginSourceSettingsKV {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, tx?: Transaction): Promise<void>;
  /** ADR 0482 — read the value inside a step and lock it until the step ends. */
  getForUpdate?<T>(key: string, tx: Transaction): Promise<T | null>;
}

/**
 * ADR 0482 — writes the record of a source change (the admin audit row) in
 * the step that writes the list: `tx` is the step's transaction, `undefined`
 * without a database. A throw rolls the list write back.
 */
export type PluginSourceChangeRecorder = (
  change: { readonly before?: StoredPluginSource; readonly after?: StoredPluginSource },
  tx: Transaction | undefined,
) => Promise<void>;

export class PluginSourceConfigError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'PluginSourceConfigError';
    this.code = code;
    this.status = status;
  }
}

export interface PluginSourceConfigStore {
  /** #1483 — true once the list was ever written (seeded or edited), also
   *  when it is empty now. Tells a first boot from a deliberate removal. */
  isInitialized(): Promise<boolean>;
  /** Persist the current list as-is, so an empty seed counts as written. */
  markInitialized(): Promise<void>;
  /** Resolved entries incl. tokens — feeds the PluginSourceClient. */
  list(): Promise<PluginSourceConfigEntry[]>;
  /** Non-secret listing for the admin UI (never leaks tokens). */
  listPublic(): Promise<StoredPluginSource[]>;
  add(input: { name: string; url: string; token?: string }, record?: PluginSourceChangeRecorder): Promise<void>;
  update(
    name: string,
    patch: { url?: string; token?: string | null },
    record?: PluginSourceChangeRecorder,
  ): Promise<void>;
  remove(name: string, record?: PluginSourceChangeRecorder): Promise<void>;
}

export interface VaultBackedPluginSourceConfigStoreDeps {
  settings: PluginSourceSettingsKV;
  vault: SecretVault;
  /** ADR 0482 — the list write and its record run as one step. Absent (no
   *  database, in-memory list): they run one after the other, as before. */
  transaction?: RunInTransaction;
}

/**
 * Default `PluginSourceConfigStore` — non-secret list in the KV, tokens in the
 * vault. Works over any `PluginSourceSettingsKV` (Postgres or in-memory).
 */
export class VaultBackedPluginSourceConfigStore implements PluginSourceConfigStore {
  constructor(private readonly deps: VaultBackedPluginSourceConfigStoreDeps) {}

  /**
   * One change at a time, from its first read to the end of its vault
   * clean-up. A token of an older row sits under the source's name in the
   * vault, and the row lock of the step ends at the commit: without this,
   * the clean-up after a removal could delete the token of a source changed
   * again under the same name. `list()` takes it too, so the live client is
   * never built while a change is still open.
   */
  private readonly withChangeLock = createKeyedMutex();
  private exclusively<T>(work: () => Promise<T>): Promise<T> {
    return this.withChangeLock('sources', work);
  }

  private async readList(): Promise<StoredPluginSourceRow[]> {
    const raw = await this.deps.settings.get<StoredPluginSourceRow[]>(
      SETTING_PLUGIN_SOURCE_LIST,
    );
    return Array.isArray(raw) ? raw : [];
  }

  private async writeList(list: StoredPluginSourceRow[], tx?: Transaction): Promise<void> {
    await this.deps.settings.set(SETTING_PLUGIN_SOURCE_LIST, list, tx);
  }

  /** The list inside a step, its row locked against a concurrent change. */
  private async readListInStep(tx: Transaction | undefined): Promise<StoredPluginSourceRow[]> {
    if (!tx || !this.deps.settings.getForUpdate) return this.readList();
    const raw = await this.deps.settings.getForUpdate<StoredPluginSourceRow[]>(SETTING_PLUGIN_SOURCE_LIST, tx);
    return Array.isArray(raw) ? raw : [];
  }

  async isInitialized(): Promise<boolean> {
    return (await this.deps.settings.get(SETTING_PLUGIN_SOURCE_LIST)) !== null;
  }

  async markInitialized(): Promise<void> {
    await this.writeList(await this.readList());
  }

  async listPublic(): Promise<StoredPluginSource[]> {
    return (await this.readList()).map(publicView);
  }

  async list(): Promise<PluginSourceConfigEntry[]> {
    return this.exclusively(async () => {
      const stored = await this.readList();
      const out: PluginSourceConfigEntry[] = [];
      for (const r of stored) {
        const entry: PluginSourceConfigEntry = { name: r.name, url: r.url };
        if (r.has_token) {
          const token = await this.deps.vault.get(PLUGIN_SOURCE_VAULT_OWNER, tokenKey(r));
          if (token) entry.token = token;
        }
        out.push(entry);
      }
      return out;
    });
  }

  /**
   * ADR 0482 — the token goes to the vault BEFORE the step (the list must not
   * claim a token the vault does not hold) under a key of its own, which the
   * step publishes with the row and its record. After a failed step the
   * token is deleted only when the list read back does not name it.
   */
  async add(
    input: {
      name: string;
      url: string;
      token?: string;
    },
    record?: PluginSourceChangeRecorder,
  ): Promise<void> {
    assertName(input.name);
    assertUrl(input.url);
    return this.exclusively(() => this.addExclusively(input, record));
  }

  private async addExclusively(
    input: { name: string; url: string; token?: string },
    record?: PluginSourceChangeRecorder,
  ): Promise<void> {
    if ((await this.readList()).some((r) => r.name === input.name)) throw duplicate(input.name);
    const hasToken = typeof input.token === 'string' && input.token.length > 0;
    const stagedKey = hasToken ? newTokenKey(input.name) : undefined;
    const row: StoredPluginSourceRow = {
      name: input.name,
      url: input.url,
      has_token: hasToken,
      ...(stagedKey ? { token_ref: stagedKey } : {}),
    };
    try {
      // Inside the clean-up: a vault may hold the value in memory before the
      // write that then fails.
      if (stagedKey) {
        await this.deps.vault.set(PLUGIN_SOURCE_VAULT_OWNER, stagedKey, input.token!);
      }
      await runStep(this.deps.transaction, async (tx) => {
        const list = await this.readListInStep(tx);
        if (list.some((r) => r.name === input.name)) throw duplicate(input.name);
        list.push(row);
        await this.writeList(list, tx);
        await record?.({ after: publicView(row) }, tx);
      });
    } catch (err) {
      if (stagedKey) await this.dropStagedToken(input.name, stagedKey, err);
      throw err;
    }
  }

  /**
   * ADR 0482 — a new token goes to the vault before the step under a key of
   * its own, and the step publishes that key with the list and its record.
   * The old token is never overwritten: a failed step leaves the list naming
   * it, also when the clean-up of the new one fails or the process stops in
   * between. The replaced or cleared token leaves the vault only after the
   * commit (a stored token the list no longer names is inert).
   */
  async update(
    name: string,
    patch: { url?: string; token?: string | null },
    record?: PluginSourceChangeRecorder,
  ): Promise<void> {
    if (patch.url !== undefined) assertUrl(patch.url);
    return this.exclusively(() => this.updateExclusively(name, patch, record));
  }

  private async updateExclusively(
    name: string,
    patch: { url?: string; token?: string | null },
    record?: PluginSourceChangeRecorder,
  ): Promise<void> {
    if (!(await this.readList()).some((r) => r.name === name)) throw notFound(name);
    const clearToken = patch.token === null || patch.token === '';
    const setToken = typeof patch.token === 'string' && patch.token.length > 0;
    const stagedKey = setToken ? newTokenKey(name) : undefined;
    let retiredKey: string | undefined;
    try {
      // Inside the clean-up: a vault may hold the new value in memory before
      // the write that then fails.
      if (stagedKey) {
        await this.deps.vault.set(PLUGIN_SOURCE_VAULT_OWNER, stagedKey, patch.token!);
      }
      await runStep(this.deps.transaction, async (tx) => {
        const list = await this.readListInStep(tx);
        const idx = list.findIndex((r) => r.name === name);
        if (idx < 0) throw notFound(name);
        const before = list[idx]!;
        const row: StoredPluginSourceRow = { ...before };
        if (patch.url !== undefined) row.url = patch.url;
        if (clearToken) {
          row.has_token = false;
          delete row.token_ref;
        }
        if (stagedKey) {
          row.has_token = true;
          row.token_ref = stagedKey;
        }
        list[idx] = row;
        await this.writeList(list, tx);
        await record?.({ before: publicView(before), after: publicView(row) }, tx);
        retiredKey = (clearToken || setToken) && before.has_token ? tokenKey(before) : undefined;
      });
    } catch (err) {
      if (stagedKey) await this.dropStagedToken(name, stagedKey, err);
      throw err;
    }
    if (retiredKey) await this.forgetToken(retiredKey);
    // A token an earlier change could not delete may still sit under the name.
    else if (clearToken) await this.forgetToken(name);
  }

  /** ADR 0482 — the list write and its record are one step; the token leaves
   *  the vault after the commit. */
  async remove(name: string, record?: PluginSourceChangeRecorder): Promise<void> {
    return this.exclusively(() => this.removeExclusively(name, record));
  }

  private async removeExclusively(name: string, record?: PluginSourceChangeRecorder): Promise<void> {
    let key = name;
    await runStep(this.deps.transaction, async (tx) => {
      const list = await this.readListInStep(tx);
      const before = list.find((r) => r.name === name);
      if (!before) throw notFound(name);
      await this.writeList(
        list.filter((r) => r.name !== name),
        tx,
      );
      await record?.({ before: publicView(before) }, tx);
      key = tokenKey(before);
    });
    await this.forgetToken(key);
  }

  /** Best effort: a token the list does not name is never sent. */
  private async forgetToken(key: string): Promise<void> {
    try {
      await this.deps.vault.deleteKey(PLUGIN_SOURCE_VAULT_OWNER, key);
    } catch (err) {
      console.error(
        `[plugin-source] could not delete the stored token '${key}':`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  /**
   * The token staged for a change whose step failed. A step can fail after
   * its commit went through (the connection broke on the answer), so the
   * token is deleted only when the list read back does not name it; when the
   * list cannot be read it stays, unnamed and never sent. It also stays when
   * the commit outcome is unknown: the step may still commit after this read.
   */
  private async dropStagedToken(name: string, stagedKey: string, cause: unknown): Promise<void> {
    if (cause instanceof CommitOutcomeUnknownError) {
      console.error(
        `[plugin-source] the outcome of a token change of '${name}' is unknown; the staged token stays in the vault`,
      );
      return;
    }
    try {
      const row = (await this.readList()).find((r) => r.name === name);
      if (row?.token_ref === stagedKey) return;
    } catch (err) {
      console.error(
        `[plugin-source] could not check the list after a failed token change of '${name}'; the unused token stays in the vault:`,
        err instanceof Error ? err.message : String(err),
      );
      return;
    }
    await this.forgetToken(stagedKey);
  }
}

function duplicate(name: string): PluginSourceConfigError {
  return new PluginSourceConfigError('source_config.duplicate', `a source named '${name}' already exists`, 409);
}

/** In-memory `PluginSourceSettingsKV` for DB-less boots and tests. JSON round-trips
 *  on read to mimic Postgres jsonb (no aliasing of the stored value). */
export class InMemoryPluginSourceSettings implements PluginSourceSettingsKV {
  private readonly map = new Map<string, string>();
  async get<T>(key: string): Promise<T | null> {
    const raw = this.map.get(key);
    return raw === undefined ? null : (JSON.parse(raw) as T);
  }
  async set(key: string, value: unknown): Promise<void> {
    this.map.set(key, JSON.stringify(value));
  }
}

/**
 * Seed the store on first boot, and only then (#1483). `seed` is the parsed
 * `PLUGIN_SOURCES`: `undefined` when the variable is unset (→ the public
 * default `registry.idaria.ai`), `[]` when the administrator set it to `'[]'` (→ no
 * source). Once the list has been written — by this seed or by an admin —
 * this is a no-op, so a list the admin emptied stays empty across restarts.
 * Safe to call on every boot.
 */
export async function seedPluginSourcesOnFirstBoot(
  store: PluginSourceConfigStore,
  seed: PluginSourceConfigEntry[] | undefined,
  log: (msg: string) => void = (m) => console.log(m),
): Promise<void> {
  if (await store.isInitialized()) return;
  const toSeed: PluginSourceConfigEntry[] = seed ?? [{ ...DEFAULT_PLUGIN_SOURCE }];
  let added = 0;
  for (const r of toSeed) {
    try {
      await store.add({ name: r.name, url: r.url, token: r.token });
      added++;
    } catch (err) {
      log(
        `[plugin-source] seed skipped '${r.name}': ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
  if (toSeed.length > 0 && added === 0) {
    // Nothing the administrator asked for could be stored (a vault outage, say).
    // Leave the list unwritten so the next boot tries again, rather than
    // recording "deliberately empty" and losing the configured sources.
    log('[plugin-source] seeding failed for every source — will retry on next boot');
    return;
  }
  await store.markInitialized();
  log(
    toSeed.length === 0
      ? '[plugin-source] PLUGIN_SOURCES is empty — starting without a plugin source'
      : `[plugin-source] seeded ${toSeed.length} default source${
          toSeed.length === 1 ? '' : 's'
        } (${toSeed.map((r) => r.name).join(', ')})`,
  );
}

// ----- validation ----------------------------------------------------------

function assertName(name: string): void {
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    throw new PluginSourceConfigError(
      'source_config.invalid_name',
      "name must match /^[a-z0-9][a-z0-9._-]{0,63}$/i",
      400,
    );
  }
}

function assertUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new PluginSourceConfigError(
      'source_config.invalid_url',
      `'${url}' is not a valid URL`,
      400,
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new PluginSourceConfigError(
      'source_config.invalid_url',
      'source url must be http(s)',
      400,
    );
  }
}

function notFound(name: string): PluginSourceConfigError {
  return new PluginSourceConfigError(
    'source_config.not_found',
    `no source named '${name}'`,
    404,
  );
}
