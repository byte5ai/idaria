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

import type { PluginSourceConfigEntry } from '../api/plugin-source-v1.js';
import type { SecretVault } from '../secrets/vault.js';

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
  set(key: string, value: unknown): Promise<void>;
}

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
  add(input: { name: string; url: string; token?: string }): Promise<void>;
  update(
    name: string,
    patch: { url?: string; token?: string | null },
  ): Promise<void>;
  remove(name: string): Promise<void>;
}

export interface VaultBackedPluginSourceConfigStoreDeps {
  settings: PluginSourceSettingsKV;
  vault: SecretVault;
}

/**
 * Default `PluginSourceConfigStore` — non-secret list in the KV, tokens in the
 * vault. Works over any `PluginSourceSettingsKV` (Postgres or in-memory).
 */
export class VaultBackedPluginSourceConfigStore implements PluginSourceConfigStore {
  constructor(private readonly deps: VaultBackedPluginSourceConfigStoreDeps) {}

  private async readList(): Promise<StoredPluginSource[]> {
    const raw = await this.deps.settings.get<StoredPluginSource[]>(
      SETTING_PLUGIN_SOURCE_LIST,
    );
    return Array.isArray(raw) ? raw : [];
  }

  private async writeList(list: StoredPluginSource[]): Promise<void> {
    await this.deps.settings.set(SETTING_PLUGIN_SOURCE_LIST, list);
  }

  async isInitialized(): Promise<boolean> {
    // `readList` maps "never written" and "emptied" to the same [] — the raw
    // value does not: an emptied list is stored as [], a fresh one is null.
    return (await this.deps.settings.get(SETTING_PLUGIN_SOURCE_LIST)) !== null;
  }

  async markInitialized(): Promise<void> {
    await this.writeList(await this.readList());
  }

  async listPublic(): Promise<StoredPluginSource[]> {
    return this.readList();
  }

  async list(): Promise<PluginSourceConfigEntry[]> {
    const stored = await this.readList();
    const out: PluginSourceConfigEntry[] = [];
    for (const r of stored) {
      const entry: PluginSourceConfigEntry = { name: r.name, url: r.url };
      if (r.has_token) {
        const token = await this.deps.vault.get(PLUGIN_SOURCE_VAULT_OWNER, r.name);
        if (token) entry.token = token;
      }
      out.push(entry);
    }
    return out;
  }

  async add(input: {
    name: string;
    url: string;
    token?: string;
  }): Promise<void> {
    assertName(input.name);
    assertUrl(input.url);
    const list = await this.readList();
    if (list.some((r) => r.name === input.name)) {
      throw new PluginSourceConfigError(
        'source_config.duplicate',
        `a source named '${input.name}' already exists`,
        409,
      );
    }
    const hasToken = typeof input.token === 'string' && input.token.length > 0;
    if (hasToken) {
      await this.deps.vault.set(PLUGIN_SOURCE_VAULT_OWNER, input.name, input.token!);
    }
    list.push({ name: input.name, url: input.url, has_token: hasToken });
    await this.writeList(list);
  }

  async update(
    name: string,
    patch: { url?: string; token?: string | null },
  ): Promise<void> {
    const list = await this.readList();
    const idx = list.findIndex((r) => r.name === name);
    if (idx < 0) throw notFound(name);
    const row = { ...list[idx]! };

    if (patch.url !== undefined) {
      assertUrl(patch.url);
      row.url = patch.url;
    }
    if (patch.token !== undefined) {
      if (patch.token === null || patch.token === '') {
        await this.deps.vault.deleteKey(PLUGIN_SOURCE_VAULT_OWNER, name);
        row.has_token = false;
      } else {
        await this.deps.vault.set(PLUGIN_SOURCE_VAULT_OWNER, name, patch.token);
        row.has_token = true;
      }
    }
    list[idx] = row;
    await this.writeList(list);
  }

  async remove(name: string): Promise<void> {
    const list = await this.readList();
    const next = list.filter((r) => r.name !== name);
    if (next.length === list.length) throw notFound(name);
    await this.deps.vault.deleteKey(PLUGIN_SOURCE_VAULT_OWNER, name);
    await this.writeList(next);
  }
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
