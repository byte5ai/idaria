// ADR-0418 — a plugin's MCP grant names tools, and consent never exceeds the
// declaration (ADR-0407's rule applied to `mcp_dependencies`).
//
// One module for every reader of that rule:
//   * the consent surface `GET|PUT /installed/:id/grants` (`mcp_tools`),
//   * the shared missing-grant derivation (`grantGap.ts`, `missing[]`),
//   * the update ingest, which drops tools the new version no longer declares.
//
// A grant WITH a tool list on a server created from a catalog entry is bound to
// the plugin's dependency on that entry. A server-wide grant (no list, from
// `PUT /plugin-mcp-grants`) is the pre-0141 shape: it is left alone here and is
// not valid on a `plugin_only` server (refused at grant time and at call time).

import type { McpServerRow, PluginMcpGrantRow } from '@idaria/orchestrator';

import type { MissingGrant, PluginMcpDependency } from '../api/admin-v1.js';
import type { Transaction } from '../platform/transaction.js';
import { MCP_TOOL_NAME_RE } from './mcpDependencies.js';

/** The store the consent surface writes through. Each write refreshes the
 *  runtime reach policy before it resolves (wired in `index.ts`); handed a
 *  step's transaction (ADR 0482), the write joins it and the refresh runs
 *  after the commit. */
export interface PluginMcpToolGrantStore {
  listServers(tx?: Transaction): Promise<readonly McpServerRow[]>;
  listForPlugin(pluginId: string, tx?: Transaction): Promise<readonly PluginMcpGrantRow[]>;
  /** Replace the tool list of the plugin's grant on the server. */
  setTools(pluginId: string, serverId: string, tools: readonly string[], actor: string, tx?: Transaction): Promise<void>;
  revoke(pluginId: string, serverId: string, tx?: Transaction): Promise<void>;
  /** Settles once the reach-policy refreshes of committed steps have run
   *  (a failed one is logged and still settles). A caller that reports a
   *  grant as in effect awaits this after its step, then asks
   *  `policyPending`. */
  policyRefreshed?(): Promise<void>;
  /** True while a grant change of the plugin is on record but the reach
   *  policy could not be refreshed since: the plugin's tool lists are closed
   *  and the refresh is retried. */
  policyPending?(pluginId: string): boolean;
  /** For a step that wrote the plugin's grants and ended without a known
   *  outcome (`CommitOutcomeUnknownError`): closes the plugin's tool lists,
   *  and once `hasEnded` says the transaction is over refreshes the reach
   *  policy from the table. Until then, and while the refresh fails, the
   *  lists stay closed and both are retried. Never rejects. */
  reconcilePolicy?(pluginId: string, hasEnded: () => Promise<boolean>): Promise<void>;
}

/** How the store reacts when the refresh after a write fails. */
export interface PluginMcpToolGrantStoreOptions {
  /** Called with the plugin whose change the policy does not hold yet. The
   *  kernel closes that plugin's tool lists, so a revoked tool is refused
   *  rather than answered from the list before the change. */
  readonly onRefreshFailed?: (pluginId: string) => void;
  /** Closes the plugin's tool lists across every refresh of the policy until
   *  the returned function is called. */
  readonly holdToolLists?: (pluginId: string) => () => void;
  /** Waits before each retry of a failed refresh; the last one repeats. */
  readonly retryDelaysMs?: readonly number[];
}

const REFRESH_RETRY_DELAYS_MS: readonly number[] = [1_000, 2_000, 5_000, 15_000, 30_000];

/** One requested change: the complete tool list for one server; `[]` revokes. */
export interface McpToolGrantRequest {
  readonly serverId: string;
  readonly tools: readonly string[];
}

export interface McpToolGrantRefusal {
  readonly status: number;
  readonly code: string;
  readonly message: string;
}

/** The tool-listed grants of one plugin, as the audit and the view record them. */
export interface McpToolGrantSnapshot {
  readonly server_id: string;
  readonly catalog_id: string | null;
  readonly tools: readonly string[];
}

const MAX_SERVERS_PER_REQUEST = 16;
const MAX_TOOLS_PER_GRANT = 128;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function discoveredToolNames(server: McpServerRow): Set<string> {
  const out = new Set<string>();
  for (const tool of server.discoveredTools) {
    if (tool && typeof tool === 'object' && typeof (tool as { name?: unknown }).name === 'string') {
      out.add((tool as { name: string }).name);
    }
  }
  return out;
}

/** Parse `mcp_tools` of a grants body. */
export function parseMcpToolsBody(raw: unknown): readonly McpToolGrantRequest[] | McpToolGrantRefusal {
  const bad = (message: string): McpToolGrantRefusal => ({ status: 400, code: 'runtime.invalid_mcp_tools', message });
  if (!Array.isArray(raw)) return bad('body.mcp_tools must be an array of { server_id, tools }');
  if (raw.length > MAX_SERVERS_PER_REQUEST) return bad(`body.mcp_tools names more than ${String(MAX_SERVERS_PER_REQUEST)} servers`);
  const out: McpToolGrantRequest[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return bad('each mcp_tools entry must be an object');
    const rec = item as Record<string, unknown>;
    const serverId = rec['server_id'];
    const tools = rec['tools'];
    if (typeof serverId !== 'string' || !UUID_RE.test(serverId)) return bad('mcp_tools[].server_id must be a server id');
    if (out.some((r) => r.serverId === serverId.toLowerCase())) return bad(`server ${serverId} is named twice`);
    if (!Array.isArray(tools) || tools.length > MAX_TOOLS_PER_GRANT) return bad('mcp_tools[].tools must be an array of tool names');
    if (tools.some((t) => typeof t !== 'string' || !MCP_TOOL_NAME_RE.test(t))) return bad('mcp_tools[].tools holds an invalid tool name');
    out.push({ serverId: serverId.toLowerCase(), tools: [...new Set(tools as string[])] });
  }
  return out;
}

/**
 * Every refusal before anything is written. Consent never exceeds the
 * declaration; on a `plugin_only` server the declaration is required.
 */
export async function checkMcpToolRequest(
  store: PluginMcpToolGrantStore | undefined,
  pluginId: string,
  mcpDeclared: boolean,
  dependencies: readonly PluginMcpDependency[],
  request: readonly McpToolGrantRequest[],
): Promise<McpToolGrantRefusal | null> {
  if (!store) {
    return { status: 503, code: 'runtime.mcp_grants_unavailable', message: 'MCP tool grants require a database — none is configured' };
  }
  if (!mcpDeclared) {
    return {
      status: 400,
      code: 'runtime.mcp_not_declared',
      message: `plugin '${pluginId}' does not declare permissions.mcp — consent cannot exceed the declaration`,
    };
  }
  const [servers, grants] = await Promise.all([store.listServers(), store.listForPlugin(pluginId)]);
  for (const change of request) {
    const server = servers.find((s) => s.id === change.serverId);
    if (!server) {
      return { status: 404, code: 'runtime.mcp_server_not_found', message: `no MCP server ${change.serverId}` };
    }
    if (change.tools.length === 0) {
      // A revoke needs no declaration, but `[]` ends a tool LIST only. A
      // server-wide grant is not this surface's to remove unnoticed: it is
      // revoked where it was given (the plugin MCP grants of the server).
      const existing = grants.find((g) => g.mcpServerId === change.serverId);
      if (existing && !Array.isArray(existing.tools)) {
        return {
          status: 409,
          code: 'runtime.mcp_grant_server_wide',
          message: `plugin '${pluginId}' holds a server-wide grant on "${server.name}", not a tool list — revoke it on the server's plugin grants`,
        };
      }
      continue;
    }
    const dependency = server.catalogId
      ? dependencies.find((d) => d.catalog_id === server.catalogId)
      : undefined;
    if (server.pluginOnly === true && !dependency) {
      return {
        status: 400,
        code: 'runtime.mcp_dependency_required',
        message: `server "${server.name}" is reserved for plugins; plugin '${pluginId}' declares no mcp_dependencies entry for its catalog id`,
      };
    }
    if (dependency) {
      const undeclared = change.tools.filter((t) => !dependency.tools.includes(t));
      if (undeclared.length > 0) {
        return {
          status: 400,
          code: 'runtime.mcp_tool_not_declared',
          message: `plugin '${pluginId}' does not declare ${undeclared.join(', ')} for "${dependency.catalog_id}" in mcp_dependencies — consent cannot exceed the declaration`,
        };
      }
    }
    const offered = discoveredToolNames(server);
    const unknown = change.tools.filter((t) => !offered.has(t));
    if (unknown.length > 0) {
      return {
        status: 400,
        code: 'runtime.mcp_tool_unknown',
        message: `server "${server.name}" does not offer ${unknown.join(', ')} — run Discover first`,
      };
    }
  }
  return null;
}

/** Write a checked request: revocations first, then lists (a half-applied change narrows). */
export async function applyMcpToolRequest(
  store: PluginMcpToolGrantStore,
  pluginId: string,
  request: readonly McpToolGrantRequest[],
  actor: string,
  tx?: Transaction,
): Promise<void> {
  for (const change of request) {
    if (change.tools.length === 0) await store.revoke(pluginId, change.serverId, tx);
  }
  for (const change of request) {
    if (change.tools.length > 0) await store.setTools(pluginId, change.serverId, change.tools, actor, tx);
  }
}

/** The tool-listed grants of a plugin, sorted, for the audit and the view. */
export async function readMcpToolSnapshot(
  store: PluginMcpToolGrantStore | undefined,
  pluginId: string,
  tx?: Transaction,
): Promise<readonly McpToolGrantSnapshot[]> {
  if (!store) return [];
  // One after the other: inside a step both share one client.
  const grants = await store.listForPlugin(pluginId, tx);
  const servers = await store.listServers(tx);
  return grants
    .filter((g) => Array.isArray(g.tools) && g.tools.length > 0)
    .map((g) => ({
      server_id: g.mcpServerId,
      catalog_id: servers.find((s) => s.id === g.mcpServerId)?.catalogId ?? null,
      tools: [...(g.tools ?? [])].sort(),
    }))
    .sort((a, b) => (a.server_id < b.server_id ? -1 : a.server_id > b.server_id ? 1 : 0));
}

/**
 * Declared tools the administrator has not granted, per dependency. A dependency
 * with no connected server from its catalog entry is missing as a whole
 * (`server_id: null`). Fails closed to "everything missing" when the store
 * cannot be read.
 */
export async function mcpToolGap(
  store: PluginMcpToolGrantStore | undefined,
  pluginId: string,
  dependencies: readonly PluginMcpDependency[],
): Promise<MissingGrant[]> {
  if (dependencies.length === 0) return [];
  let grants: readonly PluginMcpGrantRow[] = [];
  let servers: readonly McpServerRow[] = [];
  try {
    if (store) [grants, servers] = await Promise.all([store.listForPlugin(pluginId), store.listServers()]);
  } catch {
    grants = [];
    servers = [];
  }
  const missing: MissingGrant[] = [];
  for (const dep of dependencies) {
    const candidates = servers.filter((s) => s.catalogId === dep.catalog_id);
    // A server-wide grant (no list) on a server open to agents reaches every
    // tool, so nothing is missing; on a `plugin_only` server it reaches nothing
    // (the call guard refuses it) and covers no tool here either.
    const serverWide = grants.some(
      (g) =>
        !Array.isArray(g.tools) &&
        candidates.some((s) => s.id === g.mcpServerId && s.pluginOnly !== true),
    );
    if (serverWide) continue;
    const granted = new Set(
      grants
        .filter((g) => candidates.some((s) => s.id === g.mcpServerId))
        .flatMap((g) => g.tools ?? []),
    );
    const open = dep.tools.filter((t) => !granted.has(t));
    if (open.length === 0) continue;
    const serverId = grants.find((g) => candidates.some((s) => s.id === g.mcpServerId))?.mcpServerId
      ?? (candidates.length === 1 ? candidates[0]?.id : undefined);
    missing.push({ kind: 'mcp_tools', catalog_id: dep.catalog_id, server_id: serverId ?? null, tools: open });
  }
  return missing;
}

/**
 * Update ingest: a tool-listed grant bound to a dependency keeps only tools
 * BOTH versions declare for the server's catalog entry (a newly asked-for tool
 * is asked anew); a plugin that is not installed (`before === null`) keeps
 * none. Grants that end empty are revoked.
 * Server-wide grants are left alone. Throws on a failed write — the caller
 * fails the ingest rather than swap in a version on a consent it never got.
 */
export async function pruneMcpToolGrantsForVersion(
  store: PluginMcpToolGrantStore,
  pluginId: string,
  before: readonly PluginMcpDependency[] | null,
  after: readonly PluginMcpDependency[],
): Promise<readonly { serverId: string; removed: readonly string[] }[]> {
  const [grants, servers] = await Promise.all([store.listForPlugin(pluginId), store.listServers()]);
  const changes: { serverId: string; removed: string[] }[] = [];
  for (const grant of grants) {
    if (!Array.isArray(grant.tools) || grant.tools.length === 0) continue;
    const catalogId = servers.find((s) => s.id === grant.mcpServerId)?.catalogId ?? null;
    const depBefore = catalogId === null ? undefined : before?.find((d) => d.catalog_id === catalogId);
    const depAfter = catalogId === null ? undefined : after.find((d) => d.catalog_id === catalogId);
    // Not bound to a declaration (no catalog entry, or neither version names
    // it): the list stands, as for any administrator narrowing of a grant.
    if (before !== null && depBefore === undefined && depAfter === undefined) continue;
    const keep = before === null
      ? []
      : grant.tools.filter((t) => depBefore?.tools.includes(t) === true && depAfter?.tools.includes(t) === true);
    const removed = grant.tools.filter((t) => !keep.includes(t));
    if (removed.length === 0) continue;
    if (keep.length === 0) await store.revoke(pluginId, grant.mcpServerId);
    else await store.setTools(pluginId, grant.mcpServerId, keep, grant.grantedBy);
    changes.push({ serverId: grant.mcpServerId, removed });
  }
  return changes;
}

/** The graph-store reads and writes the tool-grant store adapts. */
export interface PluginMcpGrantGraph {
  listMcpServers(tx?: Transaction): Promise<readonly McpServerRow[]>;
  listPluginMcpGrantsForPlugins(pluginIds: readonly string[], tx?: Transaction): Promise<readonly PluginMcpGrantRow[]>;
  upsertPluginMcpGrant(
    pluginId: string,
    mcpServerId: string,
    grantedBy: string,
    tools: readonly string[] | null,
    tx?: Transaction,
  ): Promise<void>;
  deletePluginMcpGrant(pluginId: string, mcpServerId: string, tx?: Transaction): Promise<boolean>;
}

/**
 * The store over `plugin_mcp_grants`. `onChange` runs after every write and
 * before it resolves — the kernel passes the reach-policy refresh, so the call
 * guard never answers from a tool list older than the one on record. A write
 * inside a step (ADR 0482) refreshes after the commit instead: the refresh
 * reads the table, and before the commit it would read the old rows. The
 * step's caller awaits `policyRefreshed` before it reports the grant. A step
 * whose commit outcome is unknown runs no effect; its caller asks for
 * `reconcilePolicy` instead.
 *
 * A refresh that fails leaves the row on record and the policy without it.
 * The store then reports the plugin through `onRefreshFailed` and
 * `policyPending`, and retries the refresh until one succeeds.
 */
export function createPluginMcpToolGrantStore(
  graph: PluginMcpGrantGraph,
  onChange: () => Promise<void>,
  options: PluginMcpToolGrantStoreOptions = {},
): PluginMcpToolGrantStore {
  const delays = options.retryDelaysMs && options.retryDelaysMs.length > 0 ? options.retryDelaysMs : REFRESH_RETRY_DELAYS_MS;
  let refreshes: Promise<void> = Promise.resolve();
  // Plugin id → the start of the failed refresh. A refresh that started later
  // read the rows of that change, so its success clears the entry; one that
  // started earlier may have read older rows and clears nothing.
  const pending = new Map<string, number>();
  // Grant changes whose transaction may still commit. Their plugins' lists are
  // held closed: a refresh before the end would read the rows before the change.
  const open = new Set<{ pluginId: string; hasEnded: () => Promise<boolean>; release: () => void }>();
  let clock = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retryAttempt = 0;

  const refresh = async (): Promise<void> => {
    clock += 1;
    const started = clock;
    await onChange();
    for (const [pluginId, failedAt] of pending) {
      if (failedAt < started) pending.delete(pluginId);
    }
    if (pending.size === 0 && open.size === 0) retryAttempt = 0;
  };
  /** The retry: refresh, and let go of every open change whose transaction is over. */
  const refreshEnded = async (): Promise<void> => {
    const changes = [...open];
    const ended = await Promise.all(changes.map((change) => change.hasEnded().catch(() => false)));
    const over = changes.filter((change, i) => ended[i] === true && open.delete(change));
    // On record until a refresh that starts from here on has published.
    for (const change of over) pending.set(change.pluginId, clock);
    // The refresh starts first: one already under way read the rows before the
    // end, and once a newer one has started it no longer publishes them.
    const refreshed = refresh();
    for (const change of over) change.release();
    await refreshed;
  };
  const scheduleRetry = (): void => {
    if (retryTimer !== undefined || (pending.size === 0 && open.size === 0)) return;
    const delay = delays[Math.min(retryAttempt, delays.length - 1)] ?? 0;
    retryAttempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      refreshEnded().catch((err: unknown) => {
        console.error(
          '[mcp-grants] retrying the reach-policy refresh failed; the tool lists of the affected plugins stay closed:',
          err instanceof Error ? err.message : String(err),
        );
      }).finally(scheduleRetry);
    }, delay);
    retryTimer.unref();
  };
  /** Refresh after a write of `pluginId`; a failure closes the plugin and starts the retries. */
  const refreshAfterWrite = async (pluginId: string): Promise<void> => {
    const startedBefore = clock + 1;
    try {
      await refresh();
    } catch (err) {
      pending.set(pluginId, startedBefore);
      try {
        options.onRefreshFailed?.(pluginId);
      } finally {
        scheduleRetry();
      }
      throw err;
    }
  };
  const changed = async (pluginId: string, tx: Transaction | undefined): Promise<void> => {
    if (!tx) {
      await refreshAfterWrite(pluginId);
      return;
    }
    tx.afterCommit(() => {
      const attempt = refreshAfterWrite(pluginId).catch((err: unknown) => {
        console.error(
          `[mcp-grants] refreshing the reach policy after a committed grant change of '${pluginId}' failed; its tool lists are closed until a retry succeeds:`,
          err instanceof Error ? err.message : String(err),
        );
      });
      refreshes = Promise.all([refreshes, attempt]).then(() => undefined);
    });
  };
  return {
    policyRefreshed: () => refreshes,
    policyPending: (pluginId) => pending.has(pluginId) || [...open].some((change) => change.pluginId === pluginId),
    reconcilePolicy: async (pluginId, hasEnded) => {
      const change = { pluginId, hasEnded, release: options.holdToolLists?.(pluginId) ?? (() => undefined) };
      open.add(change);
      if (!(await hasEnded().catch(() => false))) {
        console.error(
          `[mcp-grants] a grant change of '${pluginId}' may still commit; its tool lists are closed until its transaction has ended`,
        );
        scheduleRetry();
        return;
      }
      // A retry that ran meanwhile may have let go of it already; doing so twice is harmless.
      const refreshed = refreshAfterWrite(pluginId);
      open.delete(change);
      change.release();
      await refreshed.catch((err: unknown) => {
        console.error(
          `[mcp-grants] refreshing the reach policy after a grant change of '${pluginId}' with an unknown commit outcome failed; its tool lists are closed until a retry succeeds:`,
          err instanceof Error ? err.message : String(err),
        );
      });
    },
    listServers: (tx) => graph.listMcpServers(tx),
    listForPlugin: (pluginId, tx) => graph.listPluginMcpGrantsForPlugins([pluginId], tx),
    setTools: async (pluginId, serverId, tools, actor, tx) => {
      if (tools.length === 0) throw new Error('a tool list grant needs at least one tool');
      await graph.upsertPluginMcpGrant(pluginId, serverId, actor, [...tools], tx);
      await changed(pluginId, tx);
    },
    revoke: async (pluginId, serverId, tx) => {
      await graph.deletePluginMcpGrant(pluginId, serverId, tx);
      await changed(pluginId, tx);
    },
  };
}
