import { promises as fs } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';

import type { SecretVault } from './vault.js';
import {
  VaultWriteEmitter,
  type SecretVaultWriteEvent,
  type SecretVaultWriteListener,
} from './vaultWriteEvents.js';

/**
 * Encrypted, file-backed per-agent secret vault.
 *
 * File format (vault.enc.json):
 *   {
 *     "version": 1,
 *     "iv": "<base64 12-byte IV>",
 *     "tag": "<base64 16-byte GCM auth tag>",
 *     "ciphertext": "<base64 encrypted JSON payload>"
 *   }
 *
 * Cipher: AES-256-GCM with a random IV per write. The master key is 32
 * bytes and comes from VAULT_KEY (base64) or a dev-only .dev-vault.key file.
 *
 * Writes are atomic (tmp file + rename). We encrypt the whole payload as a
 * single blob — simpler than per-entry envelopes and sufficient for the
 * target scale (O(100) agents × O(10) keys).
 */

type Agents = Map<string, Map<string, string>>;

/** The agent's namespace in `agents`, created when missing. */
function namespaceOf(agents: Agents, agentId: string): Map<string, string> {
  let ns = agents.get(agentId);
  if (!ns) {
    ns = new Map<string, string>();
    agents.set(agentId, ns);
  }
  return ns;
}

interface EncryptedFile {
  version: 1;
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface MasterKeyResult {
  key: Buffer;
  source: 'env' | 'dev-file-existed' | 'dev-file-created';
}

export class FileSecretVault implements SecretVault {
  /** What is on disk. Replaced only by a write that landed (#3124). */
  private byAgent = new Map<string, Map<string, string>>();
  private loaded = false;
  private readonly writes = new VaultWriteEmitter();

  constructor(
    private readonly filePath: string,
    private readonly masterKey: Buffer,
  ) {
    if (masterKey.length !== 32) {
      throw new Error('FileSecretVault: masterKey must be 32 bytes');
    }
  }

  async load(): Promise<void> {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as EncryptedFile;
      if (parsed.version !== 1) {
        throw new Error(`unknown vault file version: ${parsed.version}`);
      }
      const plaintext = this.decrypt(parsed);
      const payload = JSON.parse(plaintext) as {
        agents: Record<string, Record<string, string>>;
      };
      this.byAgent.clear();
      for (const [agentId, entries] of Object.entries(payload.agents ?? {})) {
        this.byAgent.set(agentId, new Map(Object.entries(entries)));
      }
    } catch (err) {
      const e = err as NodeJS.ErrnoException;
      if (e.code !== 'ENOENT') throw err;
      this.byAgent.clear();
    }
    this.loaded = true;
  }

  /**
   * #1080 — observe completed writes. Kernel-internal (the kernel owns this
   * concrete instance), deliberately not on the `SecretVault` interface.
   */
  onWrite(listener: SecretVaultWriteListener): () => void {
    return this.writes.on(listener);
  }

  async set(agentId: string, key: string, value: string): Promise<void> {
    this.ensureLoaded();
    await this.commit({ scope: agentId, keys: [key] }, (agents) => {
      namespaceOf(agents, agentId).set(key, value);
      return true;
    });
  }

  async setMany(
    agentId: string,
    entries: Record<string, string>,
  ): Promise<void> {
    this.ensureLoaded();
    const keys = Object.keys(entries);
    const apply = (agents: Agents): boolean => {
      const ns = namespaceOf(agents, agentId);
      for (const [k, v] of Object.entries(entries)) ns.set(k, v);
      return true;
    };
    if (keys.length === 0) {
      await this.persist(apply);
      return;
    }
    await this.commit({ scope: agentId, keys }, apply);
  }

  async get(agentId: string, key: string): Promise<string | undefined> {
    this.ensureLoaded();
    return this.byAgent.get(agentId)?.get(key);
  }

  async listKeys(agentId: string): Promise<string[]> {
    this.ensureLoaded();
    const ns = this.byAgent.get(agentId);
    return ns ? Array.from(ns.keys()).sort() : [];
  }

  async purge(agentId: string): Promise<void> {
    this.ensureLoaded();
    await this.commit({ scope: agentId, purged: true }, (agents) => {
      agents.delete(agentId);
      return true;
    });
  }

  async deleteKey(agentId: string, key: string): Promise<void> {
    this.ensureLoaded();
    // Decided in the queue, against the state the writes before it left: a
    // key an earlier failed write never stored is not there to delete, and
    // a delete that failed left the key, so a retry deletes it (#3124).
    await this.commit(
      { scope: agentId, keys: [key] },
      (agents) => agents.get(agentId)?.delete(key) ?? false,
    );
  }

  /**
   * Persist a change, then notify — in a `finally`, so a failed write is
   * announced too (derived caches drop and re-read what is still there).
   * Emitting AFTER the persist also covers a read that began before the
   * write: whatever it cached is dropped once the write settles. A change
   * that found nothing to do writes nothing and announces nothing.
   */
  private async commit(event: SecretVaultWriteEvent, change: (agents: Agents) => boolean): Promise<void> {
    let changed = true;
    try {
      changed = await this.persist(change);
    } finally {
      if (changed) this.writes.emit(event);
    }
  }

  private ensureLoaded(): void {
    if (!this.loaded) {
      throw new Error(
        'FileSecretVault: call load() before any other operation',
      );
    }
  }

  /**
   * Serialises {@link persistNow}. Every write applies its change to a copy of
   * the map, then crosses three `await` points (encrypt → write tmp → rename)
   * before it lands. Without this chain two interleaved writers can rename a
   * STALE snapshot last, silently losing the other write on disk.
   *
   * The map changes only once the file did (#3124): a failed write leaves it
   * as the disk has it, so a retry redoes the change and a later write never
   * carries a failed one to disk — nothing is rolled back, so nothing can
   * undo a write that landed after it.
   */
  private persistQueue: Promise<void> = Promise.resolve();

  private persist(change: (agents: Agents) => boolean): Promise<boolean> {
    const run = (): Promise<boolean> => this.persistNow(change);
    const result = this.persistQueue.then(run, run);
    // The queue itself must never stay rejected, or one failed write would
    // reject every future one. The caller still sees the real rejection.
    this.persistQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async persistNow(change: (agents: Agents) => boolean): Promise<boolean> {
    const next: Agents = new Map();
    for (const [agentId, ns] of this.byAgent) next.set(agentId, new Map(ns));
    if (!change(next)) return false;
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const agents: Record<string, Record<string, string>> = {};
    for (const [agentId, ns] of next) {
      agents[agentId] = Object.fromEntries(ns);
    }
    const plaintext = JSON.stringify({ agents });
    const envelope = this.encrypt(plaintext);
    const serialized = JSON.stringify(envelope, null, 2);
    // `pid-Date.now()` collided outright for two writes in the same
    // millisecond in one process — both wrote the same tmp path and one
    // rename raced the other's half-written file. A uuid cannot collide.
    const tmp = `${this.filePath}.tmp-${process.pid}-${crypto.randomUUID()}`;
    await fs.writeFile(tmp, serialized, { mode: 0o600, encoding: 'utf8' });
    await fs.rename(tmp, this.filePath);
    this.byAgent = next;
    return true;
  }

  private encrypt(plaintext: string): EncryptedFile {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.masterKey, iv);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return {
      version: 1,
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      ciphertext: ct.toString('base64'),
    };
  }

  private decrypt(file: EncryptedFile): string {
    const iv = Buffer.from(file.iv, 'base64');
    const tag = Buffer.from(file.tag, 'base64');
    const ct = Buffer.from(file.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.masterKey, iv);
    decipher.setAuthTag(tag);
    const pt = Buffer.concat([decipher.update(ct), decipher.final()]);
    return pt.toString('utf8');
  }
}

/**
 * Resolve the 32-byte master key used to encrypt the vault.
 *
 * Precedence:
 *   1. VAULT_KEY env (base64, 32 bytes) — production path.
 *   2. Existing dev key file under DATA_DIR/.dev-vault.key.
 *   3. Freshly generated 32-byte key written to the dev key file (LOUD warning).
 *
 * When `productionMode` is true, only step 1 is permitted — falling back to
 * a host-local dev key in production silently turns an encrypted vault into
 * plaintext-at-rest equivalence (anyone with read access to the data volume
 * can decrypt). Fail-hard instead of warn-and-continue.
 *
 * The caller is responsible for logging the source so administrators notice when
 * they're unintentionally on dev-path.
 */
export async function resolveMasterKey(
  envValue: string | undefined,
  devKeyPath: string,
  productionMode = false,
  // Names the env var in every error. The credential keychain shares this
  // resolver but reads CREDENTIAL_KEYCHAIN_KEY — its production failure used
  // to claim "VAULT_KEY is required" while VAULT_KEY was set and loaded,
  // which sent the v0.115.0 first-boot diagnosis in exactly the wrong
  // direction. An error must name the variable that is actually missing.
  envVarName = 'VAULT_KEY',
): Promise<MasterKeyResult> {
  if (envValue && envValue.length > 0) {
    const buf = Buffer.from(envValue, 'base64');
    if (buf.length !== 32) {
      throw new Error(`${envVarName} must decode to 32 bytes (base64)`);
    }
    return { key: buf, source: 'env' };
  }
  if (productionMode) {
    throw new Error(
      `${envVarName} is required when NODE_ENV=production. Refusing to fall back ` +
        `to dev key file at ${devKeyPath}. Generate one with ` +
        `\`openssl rand -base64 32\` and set it as a secret (e.g. ` +
        `\`fly secrets set ${envVarName}=...\`).`,
    );
  }
  try {
    const existing = await fs.readFile(devKeyPath, 'utf8');
    const buf = Buffer.from(existing.trim(), 'base64');
    if (buf.length !== 32) {
      throw new Error(`${devKeyPath} does not contain a valid 32-byte key`);
    }
    return { key: buf, source: 'dev-file-existed' };
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code !== 'ENOENT') throw err;
  }
  const fresh = crypto.randomBytes(32);
  await fs.mkdir(path.dirname(devKeyPath), { recursive: true });
  await fs.writeFile(devKeyPath, fresh.toString('base64'), { mode: 0o600 });
  return { key: fresh, source: 'dev-file-created' };
}
