/**
 * Epic #459 / issue #463 item 5 — Vault-backed MCP source bearer tokens.
 *
 * A catalog source (mcp_sources) may carry an optional bearer token. That
 * token is a secret-at-rest and must NEVER live on the DB row. It is stored
 * ONLY in the Vault (namespace `@idaria/mcp-registry`, key = source id),
 * mirroring `McpConfigService` (server-config secrets, `@idaria/mcp-config`).
 *
 * The runtime `McpSourceConfig` consumed by `McpSourceClient` still carries
 * a `token` field — the caller resolves it from this service when assembling
 * the config, instead of reading a plaintext column.
 */

interface Vault {
  get(namespace: string, key: string): Promise<string | undefined>;
  set(namespace: string, key: string, value: string): Promise<void>;
  deleteKey?(namespace: string, key: string): Promise<void>;
}

const VAULT_NS = '@idaria/mcp-registry';

export interface McpSourceSecretServiceDeps {
  readonly vault: Vault;
}

export class McpSourceSecretService {
  constructor(private readonly deps: McpSourceSecretServiceDeps) {}

  /** The bearer token for a source, or undefined when none is stored. */
  async getToken(sourceId: string): Promise<string | undefined> {
    return this.deps.vault.get(VAULT_NS, sourceId);
  }

  async setToken(sourceId: string, value: string): Promise<void> {
    await this.deps.vault.set(VAULT_NS, sourceId, value);
  }

  async deleteToken(sourceId: string): Promise<void> {
    await this.deps.vault.deleteKey?.(VAULT_NS, sourceId);
  }
}

/** Minimal store surface the backfill needs — satisfied by AgentGraphStore. */
export interface McpSourceTokenBackfillStore {
  listLegacyMcpSourceTokens(): Promise<readonly { id: string; token: string }[]>;
  clearLegacyMcpSourceToken(id: string): Promise<void>;
}

export interface BackfillMcpSourceTokensDeps {
  readonly store: McpSourceTokenBackfillStore;
  readonly secrets: McpSourceSecretService;
  readonly log?: (msg: string) => void;
}

/**
 * One-time, idempotent migration of legacy plaintext `mcp_sources.token`
 * values into the Vault. Safe to run on every boot: after the first pass the
 * column is NULL, so subsequent passes find nothing and do nothing. Ordered
 * write-then-clear so a crash mid-backfill leaves the token recoverable from
 * the (still-populated) column on the next boot rather than lost.
 */
export async function backfillMcpSourceTokens(
  deps: BackfillMcpSourceTokensDeps,
): Promise<number> {
  const log = deps.log ?? (() => undefined);
  const legacy = await deps.store.listLegacyMcpSourceTokens();
  if (legacy.length === 0) return 0;
  let moved = 0;
  for (const { id, token } of legacy) {
    await deps.secrets.setToken(id, token);
    await deps.store.clearLegacyMcpSourceToken(id);
    moved += 1;
  }
  log(
    `[mcp-source] backfilled ${String(moved)} legacy plaintext source token(s) into the vault`,
  );
  return moved;
}
