/**
 * Runtime enforcement policy for MCP tool grants (epic #459 W1, issue #454 —
 * hardened across two codex-review folds).
 *
 * Two enforcement layers consume this module:
 *
 * 1. **Dispatch guard** (`mcpDispatchDenial`, wired into `McpManager` as its
 *    call guard): runs on EVERY tool call, so policy changes apply instantly
 *    without waiting for a registry rebuild. Denies (a) pairs whose current
 *    verdict needs an acknowledgement that is missing or stale, and (b) pairs with no
 *    current verdict at all — "never scanned" must not be a bypass (codex
 *    fold 2; pre-0008 installs see a clear re-discover message on first use
 *    instead of a silent unscanned call).
 * 2. **Hydration filter** (`isMcpGrantBlocked`): keeps known-risky tool specs
 *    out of the model context entirely. Only known-bad pairs are filtered
 *    here (not unknowns), so existing installs keep their tool surface
 *    visible while the dispatch guard enforces scanning.
 *
 * ADR 0447 rule 6 — the store the policy reads is bound once, at boot,
 * through the one-time handle {@link installMcpGrantPolicy}; a refresh takes
 * no argument and only re-reads that store. Before a store is bound the policy
 * is empty: every MCP call is refused as unscanned, and no server is named for
 * the privacy bypass or the knowledge-graph ingest.
 *
 * Refresh points: boot, after every discover scan, after every acknowledgement. The
 * discover/acknowledgement routes additionally bump the affected grants' config epoch so
 * the registry diff actually rebuilds the agents whose tool surface changed
 * (a bare `reload()` sees no graph change from verdict rows alone).
 */
import { CURRENT_VERIFIER_VERSION, type Severity } from './skillVerdict.js';

import type { AgentGraphStore, PluginMcpGrantRow } from '@idaria/orchestrator';
import { turnContext } from '@idaria/orchestrator';

import { installMcpPrivacyBypassServers } from '@idaria/orchestrator/dist/mcpPrivacyBypass.js';
import { installMcpKgIngestServers } from '@idaria/orchestrator/dist/mcpKgIngest.js';

/** #2716 / ADR 0442 — the grant policy's slots of the two MCP server set setters, taken when this module loads. */
const setMcpPrivacyBypassServers = installMcpPrivacyBypassServers('grantPolicy');
const setMcpKgIngestServers = installMcpKgIngestServers('grantPolicy');

/** Severities that must be explicitly acknowledged before a grant is usable.
 *  `scan_failed`/`too_large_to_scan` are "not scanned clean" — treating them
 *  as silently grantable would make crashing the scanner a bypass. */
export const MCP_SEVERITIES_NEEDING_ACKNOWLEDGEMENT: ReadonlySet<Severity> = new Set([
  'high_risk',
  'scan_failed',
  'too_large_to_scan',
]);

function key(serverId: string, toolName: string): string {
  return `${serverId} ${toolName}`;
}

let blockedBySeverity: ReadonlyMap<string, Severity> = new Map<string, Severity>();
let scannedPairs: ReadonlySet<string> = new Set<string>();
let disabledServers: ReadonlySet<string> = new Set<string>();
/** ADR-0418 — servers reserved for plugins with a tool list. */
let pluginOnlyServers: ReadonlySet<string> = new Set<string>();
/** ADR-0418 — `serverId pluginId` → the granted tool list of that plugin
 *  grant. Only grants WITH a list are kept: a server-wide grant never opens a
 *  `pluginOnly` server. */
let pluginToolLists: ReadonlyMap<string, ReadonlySet<string>> = new Map<string, ReadonlySet<string>>();
/** Plugins whose tool lists no refresh publishes, with the number of holds on each. */
const heldPlugins = new Map<string, number>();
let refreshGeneration = 0;
/** ADR 0447 rule 6 — the store the policy reads, bound at boot (resolved late). */
let boundGraph: (() => AgentGraphStore | undefined) | undefined;

/** Recompute the policy state from the persisted verdicts + acknowledgements of the bound
 *  store; without a bound store (or before it resolves) nothing changes.
 *  Concurrent refreshes are serialized by generation: only the most recently
 *  STARTED refresh publishes, so an older read finishing late can never
 *  overwrite a newer blocklist with stale data (codex fold 2, race finding).
 *  Resolves true when this call published the policy, false when it did not
 *  (no store, or a newer refresh took over and has yet to finish or fail). */
export async function refreshMcpGrantPolicy(): Promise<boolean> {
  if (boundGraph === undefined) {
    // ADR 0447 rule 6 — the boot binds the store before the first refresh; a
    // refresh before that keeps the empty policy (every MCP call refused).
    console.warn('[mcp-grant-policy] refresh before the store is bound; the policy stays empty');
    return false;
  }
  const graph = boundGraph();
  if (graph === undefined) return false;
  refreshGeneration += 1;
  const generation = refreshGeneration;
  const [verdicts, acknowledgements, servers, pluginGrants] = await Promise.all([
    graph.listMcpToolVerdicts(CURRENT_VERIFIER_VERSION),
    graph.listMcpToolVerdictAcknowledgements(CURRENT_VERIFIER_VERSION),
    graph.listMcpServers(),
    // Optional on narrow test doubles; a store without it reads as "no plugin
    // tool lists", which closes every `pluginOnly` server (fail closed).
    typeof graph.listPluginMcpGrants === 'function' ? graph.listPluginMcpGrants() : Promise.resolve([]),
  ]);
  if (generation !== refreshGeneration) return false; // a newer refresh superseded us
  const acknowledgementByKey = new Map(acknowledgements.map((a) => [key(a.serverId, a.toolName), a]));
  const nextBlocked = new Map<string, Severity>();
  const nextScanned = new Set<string>();
  for (const v of verdicts) {
    const k = key(v.serverId, v.toolName);
    nextScanned.add(k);
    if (!MCP_SEVERITIES_NEEDING_ACKNOWLEDGEMENT.has(v.severity)) continue;
    const acknowledgement = acknowledgementByKey.get(k);
    if (!acknowledgement || acknowledgement.contentHash !== v.contentHash) {
      nextBlocked.set(k, v.severity);
    }
  }
  blockedBySeverity = nextBlocked;
  scannedPairs = nextScanned;
  // Disabling a server must stop its already-materialized tools too (codex
  // W2 finding): existing DomainTool closures keep pointing at the server,
  // so the dispatch guard is the layer that actually cuts them off.
  disabledServers = new Set(servers.filter((s) => s.status === 'disabled').map((s) => s.id));
  // ADR-0418 — published together with the verdict state, so a reservation and
  // the grants that may pass it can never be read from two different refreshes.
  pluginOnlyServers = new Set(servers.filter((s) => s.pluginOnly === true).map((s) => s.id));
  pluginToolLists = toolListsByGrant(pluginGrants);
  // Privacy Shield bypass is likewise read LIVE at dispatch (epic #459): a
  // reload is additive and won't update a baked marker, so publish the current
  // bypass set here — an administrator toggle takes effect on the next call.
  setMcpPrivacyBypassServers(servers.filter((s) => s.privacyBypass).map((s) => s.id));
  setMcpKgIngestServers(servers.filter((s) => s.kgIngest).map((s) => s.id));
  return true;
}

/** Hydration filter: known-bad pairs only (spec stays out of model context). */
export function isMcpGrantBlocked(serverId: string, toolName: string): boolean {
  return blockedBySeverity.has(key(serverId, toolName));
}

/** Dispatch guard for `McpManager` — returns a model-facing denial string, or
 *  null to allow. Fail-closed on unscanned pairs. */
export function mcpDispatchDenial(serverId: string, toolName: string): string | null {
  if (disabledServers.has(serverId)) {
    return `Error: MCP tool "${toolName}" is unavailable because its server is disabled. An administrator can re-enable it in the MCP Control Center.`;
  }
  const k = key(serverId, toolName);
  const severity = blockedBySeverity.get(k);
  if (severity) {
    return `Error: MCP tool "${toolName}" is blocked by the scan-verdict policy (unacknowledged "${severity}"). An administrator must acknowledge it in the MCP Control Center before it can run.`;
  }
  if (!scannedPairs.has(k)) {
    return `Error: MCP tool "${toolName}" has no current scan verdict. An administrator must run Discover on its server in the MCP Control Center so the tool is scanned before use.`;
  }
  return null;
}

function toolListsByGrant(
  grants: readonly PluginMcpGrantRow[],
): ReadonlyMap<string, ReadonlySet<string>> {
  const out = new Map<string, ReadonlySet<string>>();
  for (const g of grants) {
    if (!Array.isArray(g.tools) || g.tools.length === 0 || heldPlugins.has(g.pluginId)) continue;
    out.set(key(g.mcpServerId, g.pluginId), new Set(g.tools));
  }
  return out;
}

/** ADR-0418 — true when the server is reserved for plugins with a tool list.
 *  Feeds the agent hydration filter and the Conductor action catalog. */
export function isMcpServerPluginOnly(serverId: string): boolean {
  return pluginOnlyServers.has(serverId);
}

/**
 * ADR-0418 — the hydration filter for agent tools: a grant row whose tool is
 * blocked by its verdict, or that sits on a server reserved for plugins, never
 * reaches an agent's (or helper's) model context, whatever rows still exist.
 * The call guard refuses such calls as well; this keeps them out of sight.
 */
export function isMcpGrantHiddenFromAgents(serverId: string, toolName: string): boolean {
  return isMcpGrantBlocked(serverId, toolName) || isMcpServerPluginOnly(serverId);
}

/** Who places an MCP call, as the reach check sees it. */
export interface McpReachCaller {
  readonly kind: string | undefined;
  readonly id: string | undefined;
}

/**
 * ADR-0418 — reach check for a `pluginOnly` server. Open servers pass (null).
 * On a reserved server only a plugin call passes, and only for a tool on that
 * plugin's granted list; every other caller (agent, helper, skill, Conductor
 * action, unattributed) is refused. Pure lookups, never throws: the McpManager
 * treats a throwing guard as "allow", so this check must not be able to.
 */
export function mcpReachDenial(
  serverId: string,
  toolName: string,
  caller: McpReachCaller,
): string | null {
  if (!pluginOnlyServers.has(serverId)) return null;
  if (caller.kind === 'plugin' && typeof caller.id === 'string' && caller.id !== '') {
    if (pluginToolLists.get(key(serverId, caller.id))?.has(toolName) === true) return null;
    return `Error: MCP tool "${toolName}" is not on the tool list the administrator granted to plugin "${caller.id}" for this server.`;
  }
  return `Error: MCP tool "${toolName}" is unavailable here: its server is reserved for plugins with an administrator-granted tool list.`;
}

/**
 * The runtime McpManager's call guard: the scan/disable policy first, then
 * the ADR-0418 reach check with the caller the turn context names. The admin
 * router's own manager (Control Center test calls, administrator trust class) keeps
 * `mcpDispatchDenial` alone.
 */
export function runtimeMcpCallDenial(serverId: string, toolName: string): string | null {
  const policy = mcpDispatchDenial(serverId, toolName);
  if (policy !== null) return policy;
  let caller: McpReachCaller = { kind: undefined, id: undefined };
  try {
    const ctx = turnContext.current();
    caller = { kind: ctx?.mcpCallerKind, id: ctx?.mcpCallerId };
  } catch {
    // No readable context: the call is unattributed, which a reserved server refuses.
  }
  return mcpReachDenial(serverId, toolName, caller);
}

function resetMcpGrantPolicy(): void {
  blockedBySeverity = new Map<string, Severity>();
  scannedPairs = new Set<string>();
  disabledServers = new Set<string>();
  pluginOnlyServers = new Set<string>();
  pluginToolLists = new Map<string, ReadonlySet<string>>();
  heldPlugins.clear();
  refreshGeneration = 0;
  boundGraph = undefined;
  setMcpPrivacyBypassServers([]);
  setMcpKgIngestServers([]);
}

/**
 * Drop every tool list of one plugin from the published policy, so a reserved
 * server refuses the plugin until a refresh publishes its lists again. For a
 * grant change that committed while the refresh after it failed: the list in
 * memory may still name a revoked tool, and refusing is the safe reading.
 */
function closePluginToolLists(pluginId: string): void {
  const suffix = ` ${pluginId}`;
  pluginToolLists = new Map([...pluginToolLists].filter(([k]) => !k.endsWith(suffix)));
}

/**
 * Close the plugin's tool lists and keep them closed across every refresh,
 * whoever starts it, until the returned function is called. For a grant change
 * whose transaction may still commit: a refresh before its end reads the list
 * from before the change. Releasing publishes nothing; the next refresh does.
 */
function holdPluginToolLists(pluginId: string): () => void {
  heldPlugins.set(pluginId, (heldPlugins.get(pluginId) ?? 0) + 1);
  closePluginToolLists(pluginId);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (heldPlugins.get(pluginId) ?? 0) - 1;
    if (left > 0) heldPlugins.set(pluginId, left);
    else heldPlugins.delete(pluginId);
  };
}

/** The writer of the grant policy (ADR 0447 rules 6–7). */
export interface McpGrantPolicyWriter {
  /** Binds the store every later refresh reads (late-resolved: an accessor). */
  bindGraph(graph: () => AgentGraphStore | undefined): void;
  /** Closes the plugin's tool lists until the next refresh that publishes. */
  closePluginToolLists(pluginId: string): void;
  /** Closes the plugin's tool lists across refreshes until the returned function is called. */
  holdPluginToolLists(pluginId: string): () => void;
  /** Empties the policy and unbinds the store (tests reach it through the handle helpers). */
  reset(): void;
}

let grantPolicyInstalled = false;

/**
 * ADR 0447 rule 6 — the one-time handle of the grant policy's writer.
 * `src/index.ts` takes it when it loads, before any plugin is loaded, and
 * binds the store before it constructs the MCP manager. A second take throws.
 */
export function installMcpGrantPolicy(): McpGrantPolicyWriter {
  if (grantPolicyInstalled) throw new Error('the MCP grant policy handle is already taken');
  grantPolicyInstalled = true;
  return {
    bindGraph: (graph) => {
      boundGraph = graph;
    },
    closePluginToolLists,
    holdPluginToolLists,
    reset: resetMcpGrantPolicy,
  };
}
