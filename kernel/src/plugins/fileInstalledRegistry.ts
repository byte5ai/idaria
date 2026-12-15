import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { AgentId } from '../api/admin-v1.js';
import { createKeyedMutex } from '../platform/keyedMutex.js';
import type { ActivationFailure } from './activationFailure.js';
import {
  blockActivation,
  ConfigChangeRefusedError,
  bumpFailure,
  type InstalledAgent,
  type InstalledRegistry,
} from './installedRegistry.js';

/**
 * File-backed installed-agents registry. No encryption — entries are
 * non-secret metadata (id, version, timestamps, non-secret config values).
 * Atomic write via tmp + rename.
 */

/** The file is written whole, so every write shares one queue. */
const WRITE_KEY = 'file';

interface RegistryFile {
  version: 1;
  agents: Record<AgentId, InstalledAgent>;
}

/**
 * ADR 0446 — runs before a config change is stored; a throw aborts the change.
 * The kernel records there what a later data purge needs of the old values.
 */
export type ConfigChangeGuard = (
  id: AgentId,
  before: Readonly<Record<string, unknown>>,
  after: Readonly<Record<string, unknown>>,
) => Promise<void>;

export class FileInstalledRegistry implements InstalledRegistry {
  private agents = new Map<AgentId, InstalledAgent>();
  private loaded = false;
  private configChangeGuard: ConfigChangeGuard | undefined;
  private readonly oneWrite = createKeyedMutex();

  constructor(private readonly filePath: string) {}

  /** ADR 0446 — set once at boot; every `updateConfig`, `updateVersion` and a
   *  `register` over an existing entry passes it first (#2727). */
  setConfigChangeGuard(guard: ConfigChangeGuard): void {
    this.configChangeGuard = guard;
  }

  /** Run the guard; a throw becomes {@link ConfigChangeRefusedError}. */
  private async guardConfigChange(
    id: AgentId,
    before: Readonly<Record<string, unknown>>,
    after: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    if (!this.configChangeGuard) return;
    try {
      await this.configChangeGuard(id, before, after);
    } catch (err) {
      console.error(
        `[installed-registry] config change of ${id} refused:`,
        err instanceof Error ? err.message : err,
      );
      throw new ConfigChangeRefusedError(id);
    }
  }

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as RegistryFile;
      if (parsed.version !== 1) {
        throw new Error(`unknown registry version: ${parsed.version}`);
      }
      this.agents = new Map(Object.entries(parsed.agents ?? {}));
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e.code !== 'ENOENT') throw err;
      this.agents = new Map();
    }
    this.loaded = true;
  }

  list(): InstalledAgent[] {
    this.ensureLoaded();
    return Array.from(this.agents.values()).sort((a, b) =>
      a.id.localeCompare(b.id),
    );
  }

  get(id: AgentId): InstalledAgent | undefined {
    this.ensureLoaded();
    return this.agents.get(id);
  }

  has(id: AgentId): boolean {
    this.ensureLoaded();
    return this.agents.has(id);
  }

  async register(entry: InstalledAgent): Promise<void> {
    // Over an existing entry this replaces its config like `updateConfig`.
    await this.change(entry.id, async (current) => {
      if (current) await this.guardConfigChange(entry.id, current.config, entry.config);
      return entry;
    });
  }

  async remove(id: AgentId): Promise<void> {
    await this.change(id, () => null);
  }

  async markActivationFailed(
    id: AgentId,
    error: string | ActivationFailure,
    unresolvedRequires?: readonly string[],
  ): Promise<void> {
    await this.change(
      id,
      (current) => current && bumpFailure(current, error, new Date().toISOString(), unresolvedRequires),
    );
  }

  async markActivationBlocked(
    id: AgentId,
    error: string | ActivationFailure,
  ): Promise<void> {
    await this.change(id, (current) => current && blockActivation(current, error, new Date().toISOString()));
  }

  async markActivationSucceeded(id: AgentId): Promise<void> {
    await this.change(id, (current) => {
      if (!current) return undefined;
      // OM-16 — `last_activated_at` is stamped on EVERY success:
      // `readiness.verified_at` is derived from this timestamp and a stale one
      // would misreport when the plugin was last proven to work.
      const next: InstalledAgent = {
        ...current,
        last_activated_at: new Date().toISOString(),
      };
      delete next.activation_failure_count;
      delete next.last_activation_error;
      delete next.last_activation_error_at;
      delete next.last_activation_error_code;
      delete next.unresolved_requires;
      return next;
    });
  }

  async acceptConductorOnlyTools(id: AgentId, tools: readonly string[]): Promise<void> {
    await this.change(id, (current) => {
      if (!current) return undefined;
      const sorted = [...tools].sort();
      if (JSON.stringify(current.conductor_only_tools ?? null) === JSON.stringify(sorted)) return undefined;
      return { ...current, conductor_only_tools: sorted };
    });
  }

  async clearActivationError(id: AgentId): Promise<void> {
    await this.change(id, (current) => {
      if (!current) return undefined;
      const wasErrored = current.status === 'errored';
      const hadAnyErrorField =
        current.activation_failure_count !== undefined ||
        current.last_activation_error !== undefined ||
        current.last_activation_error_at !== undefined ||
        current.last_activation_error_code !== undefined ||
        current.unresolved_requires !== undefined;
      if (!wasErrored && !hadAnyErrorField) return undefined;
      const next: InstalledAgent = { ...current };
      delete next.activation_failure_count;
      delete next.last_activation_error;
      delete next.last_activation_error_at;
      delete next.last_activation_error_code;
      delete next.unresolved_requires;
      if (wasErrored) next.status = 'active';
      return next;
    });
  }

  async updateConfig(
    id: AgentId,
    config: Record<string, unknown>,
  ): Promise<void> {
    await this.change(id, async (current) => {
      if (!current) {
        throw new Error(`FileInstalledRegistry: no agent with id '${id}'`);
      }
      await this.guardConfigChange(id, current.config, config);
      return { ...current, config };
    });
  }

  async updateVersion(
    id: AgentId,
    newVersion: string,
    newConfig: Record<string, unknown>,
  ): Promise<void> {
    await this.change(id, async (current) => {
      if (!current) {
        throw new Error(`FileInstalledRegistry: no agent with id '${id}'`);
      }
      await this.guardConfigChange(id, current.config, newConfig);
      return { ...current, installed_version: newVersion, config: newConfig };
    });
  }

  /**
   * The one way an entry changes. Writes run one after the other; each reads
   * the entry, builds its successor (`null` removes it, `undefined` changes
   * nothing), writes the file from a copy of the map and swaps the copy in
   * only once the file holds it. Memory therefore never shows a value the
   * file lacks: a failed write leaves the prior entry in place and rejects,
   * and a waiting writer builds on what was stored, so neither overwrites the
   * other.
   */
  private change(
    id: AgentId,
    successor: (
      current: InstalledAgent | undefined,
    ) => InstalledAgent | null | undefined | Promise<InstalledAgent | null | undefined>,
  ): Promise<void> {
    this.ensureLoaded();
    return this.oneWrite(WRITE_KEY, async () => {
      const current = this.agents.get(id);
      const entry = await successor(current);
      if (entry === undefined || (entry === null && current === undefined)) return;
      const agents = new Map(this.agents);
      if (entry === null) agents.delete(id);
      else agents.set(id, entry);
      await this.persist(agents);
      this.agents = agents;
    });
  }

  private ensureLoaded(): void {
    if (!this.loaded) {
      throw new Error(
        'FileInstalledRegistry: call load() before any other operation',
      );
    }
  }

  private async persist(agents: ReadonlyMap<AgentId, InstalledAgent>): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const file: RegistryFile = {
      version: 1,
      agents: Object.fromEntries(agents),
    };
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    try {
      await fs.writeFile(tmp, JSON.stringify(file, null, 2), {
        mode: 0o600,
        encoding: 'utf8',
      });
      await fs.rename(tmp, this.filePath);
    } catch (err) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
  }
}
