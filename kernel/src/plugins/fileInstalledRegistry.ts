import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { AgentId } from '../api/admin-v1.js';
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
    this.ensureLoaded();
    // #2727 — over an existing entry this replaces its config like `updateConfig`.
    const current = this.agents.get(entry.id);
    if (current) await this.guardConfigChange(entry.id, current.config, entry.config);
    this.agents.set(entry.id, entry);
    await this.persist();
  }

  async remove(id: AgentId): Promise<void> {
    this.ensureLoaded();
    const removed = this.agents.get(id);
    this.agents.delete(id);
    try {
      await this.persist();
    } catch (err) {
      // The file still names the entry and the next boot would load it:
      // memory follows the file, so the removal can be tried again instead
      // of answering "not installed" until then.
      if (removed && !this.agents.has(id)) this.agents.set(id, removed);
      throw err;
    }
  }

  async markActivationFailed(
    id: AgentId,
    error: string | ActivationFailure,
    unresolvedRequires?: readonly string[],
  ): Promise<void> {
    this.ensureLoaded();
    const current = this.agents.get(id);
    if (!current) return;
    this.agents.set(
      id,
      bumpFailure(current, error, new Date().toISOString(), unresolvedRequires),
    );
    await this.persist();
  }

  async markActivationBlocked(
    id: AgentId,
    error: string | ActivationFailure,
  ): Promise<void> {
    this.ensureLoaded();
    const current = this.agents.get(id);
    if (!current) return;
    this.agents.set(id, blockActivation(current, error, new Date().toISOString()));
    await this.persist();
  }

  async markActivationSucceeded(id: AgentId): Promise<void> {
    this.ensureLoaded();
    const current = this.agents.get(id);
    if (!current) return;
    // OM-16 — `last_activated_at` is stamped on EVERY success, so the previous
    // "nothing to clear → skip the write" short-circuit no longer applies:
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
    this.agents.set(id, next);
    await this.persist();
  }

  async acceptConductorOnlyTools(id: AgentId, tools: readonly string[]): Promise<void> {
    this.ensureLoaded();
    const current = this.agents.get(id);
    if (!current) return;
    const sorted = [...tools].sort();
    if (JSON.stringify(current.conductor_only_tools ?? null) === JSON.stringify(sorted)) return;
    this.agents.set(id, { ...current, conductor_only_tools: sorted });
    await this.persist();
  }

  async clearActivationError(id: AgentId): Promise<void> {
    this.ensureLoaded();
    const current = this.agents.get(id);
    if (!current) return;
    const wasErrored = current.status === 'errored';
    const hadAnyErrorField =
      current.activation_failure_count !== undefined ||
      current.last_activation_error !== undefined ||
      current.last_activation_error_at !== undefined ||
      current.last_activation_error_code !== undefined ||
      current.unresolved_requires !== undefined;
    if (!wasErrored && !hadAnyErrorField) return;
    const next: InstalledAgent = { ...current };
    delete next.activation_failure_count;
    delete next.last_activation_error;
    delete next.last_activation_error_at;
    delete next.last_activation_error_code;
    delete next.unresolved_requires;
    if (wasErrored) next.status = 'active';
    this.agents.set(id, next);
    await this.persist();
  }

  async updateConfig(
    id: AgentId,
    config: Record<string, unknown>,
  ): Promise<void> {
    this.ensureLoaded();
    const current = this.agents.get(id);
    if (!current) {
      throw new Error(`FileInstalledRegistry: no agent with id '${id}'`);
    }
    await this.guardConfigChange(id, current.config, config);
    this.agents.set(id, { ...current, config });
    await this.persist();
  }

  async updateVersion(
    id: AgentId,
    newVersion: string,
    newConfig: Record<string, unknown>,
  ): Promise<void> {
    this.ensureLoaded();
    const current = this.agents.get(id);
    if (!current) {
      throw new Error(`FileInstalledRegistry: no agent with id '${id}'`);
    }
    await this.guardConfigChange(id, current.config, newConfig);
    this.agents.set(id, {
      ...current,
      installed_version: newVersion,
      config: newConfig,
    });
    await this.persist();
  }

  private ensureLoaded(): void {
    if (!this.loaded) {
      throw new Error(
        'FileInstalledRegistry: call load() before any other operation',
      );
    }
  }

  private async persist(): Promise<void> {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const file: RegistryFile = {
      version: 1,
      agents: Object.fromEntries(this.agents),
    };
    const tmp = `${this.filePath}.tmp-${process.pid}-${Date.now()}`;
    await fs.writeFile(tmp, JSON.stringify(file, null, 2), {
      mode: 0o600,
      encoding: 'utf8',
    });
    await fs.rename(tmp, this.filePath);
  }
}
