/**
 * Agent Builder P2/P4 — hydrate an agent's agent runtime with the DomainTools
 * built from its DB-defined helpers (`agent_helpers` + `agent_tool_grants`
 * + `skills`).
 *
 * Bridges the registry's `ActiveAgent` graph slices into
 * `buildHelperDomainTools` and registers the result on the built
 * agent runtime — the same `registerDomainTool` seam the kernel uses for
 * plugin-provided domain agents. Adapters here turn:
 *   - a `mcp_servers` row → an `McpServerConfig` (header coercion), and
 *   - a native registry entry → a `LocalHelperTool` (so a helper can call
 *     a top-level native tool that was granted to it).
 */

import {
  createAnthropicProvider,
  type AnthropicClient,
} from '@idaria/llm-adapter-anthropic';
import type { EffortLevel } from '@idaria/llm-provider';
import { nativeToolResultText, type LocalHelperTool, type ModelPolicy } from '@idaria/plugin-api';
import { resolveClaudeCliBin } from '../platform/cliBinary.js';
import {
  buildHelperDomainTools,
  createLongRunningHelperTool,
  createScopedMemoryHelperTool,
  mcpGrantHeldBy,
  mcpNativeHandler,
  mcpToolNameFromRef,
  mcpToolToNativeSpec,
  recordHelperToolProvider,
  splitCommand,
  turnContext,
  MEMORY_TOOL_NAME,
  type DomainTool,
  type ResumableTaskSource,
  type TaskStore,
  type DomainToolSpec,
  type McpConfigField,
  type McpManager,
  type McpServerConfig,
  type McpServerRow,
  type McpToolDescriptor,
  type NativeToolRegistry,
  type SkillRow,
  type HelperMemoryResolver,
  type SkillToolBindingRow,
  type HelperRow,
  type ToolGrantRow,
} from '@idaria/orchestrator';
import type { KernelBuiltMarker } from '@idaria/orchestrator/dist/kernelBuilt.js';

/** Minimal structural view of a BuiltAgentRuntime's domain-tool surface. */
interface DomainToolHost {
  readonly agentRuntime: {
    /** #1598 — owner of the deferred native tools registered below. */
    readonly agentId?: string;
    /** #1598 — the parent's plugin-assignment check; a helper's `native`
     *  grant may only name a tool the parent itself is granted. */
    isToolGranted?(name: string, pluginId: string | undefined, agentScope?: string): boolean;
    /** #2050 — the subset rule for a helper's native grant (see `AgentRuntime`). */
    holdsNativeTool?(name: string): boolean;
    /** #2050 — the agent's other tools, which a helper tool name must not shadow. */
    listDomainTools?(): readonly { readonly name: string; readonly helper?: unknown }[];
    listNativeToolNames?(): readonly string[];
    /** #2050 — the agent's budget its helpers stay within. */
    turnBudget?(): { readonly maxTokens: number; readonly maxIterations: number };
    hasDomainTool(name: string): boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    registerDomainTool(tool: any): void;
  };
}

/**
 * #2050 — the parent agent as it is NOW (the registry's live entry), read on
 * every helper tool call: what the agent holds decides what its helpers may
 * use, not the snapshot the helpers were built from.
 */
export interface LiveParentView {
  readonly toolGrants: readonly ToolGrantRow[];
  holdsNativeTool(name: string): boolean;
}

export interface HelperGraphSlice {
  readonly helpers: readonly HelperRow[];
  readonly toolGrants: readonly ToolGrantRow[];
  readonly skills: readonly SkillRow[];
}

export interface HydrateDeps {
  readonly client: AnthropicClient;
  readonly nativeToolRegistry: NativeToolRegistry;
  readonly mcpManager: McpManager;
  readonly mcpServers: readonly McpServerRow[];
  readonly defaultModel: string;
  readonly defaultMaxTokens?: number;
  readonly defaultMaxIterations?: number;
  /** `HELPER_EFFORT` — absent = no effort sent. */
  readonly defaultEffort?: EffortLevel;
  readonly hostIsCliProvider?: boolean;
  /** ADR 0447 rule 2 — the kernel's marker for the CLI helpers built here. */
  readonly markKernelBuilt?: KernelBuiltMarker;
  readonly cliModelAlias?: (model: string) => string;
  /** Scan-verdict policy gate (issue #454) — see `mcpGrantPolicy.ts`. Applied
   *  to both the helper grant path and the top-level DomainTool pass. */
  readonly blockedMcpGrant?: (serverId: string, toolName: string) => boolean;
  /** Working modes attached to this agent (issue #456): skills whose
   *  frontmatter declares `requires_tools` contracts get their ADMINISTRATOR-bound
   *  MCP tools registered as DomainTools with skill attribution. */
  readonly workingModes?: readonly SkillRow[];
  /** Administrator bindings for skill capability contracts (issue #456). */
  readonly skillToolBindings?: readonly SkillToolBindingRow[];
  /**
   * W2-2 (issue #543) — helper tool names (`ask_<slug>`) that ALSO get the
   * non-blocking `<name>_start`/`_status`/`_list` triple, so a slow helper
   * stops blocking the chat turn it was delegated from.
   *
   * Opt-in per helper, and deliberately NOT a DB column: a column needs a
   * migration, and `0031`/`0032` are taken by parallel units. Sourced from
   * `LONG_RUNNING_HELPER_TOOLS` config so it is administrator-settable today; the
   * per-helper DB flag is the follow-up that owns the migration.
   *
   * The blocking `ask_<slug>` tool stays registered either way — a helper
   * that answers in seconds is better inline, and the model picks by name.
   */
  readonly longRunningHelperTools?: readonly string[];
  /** Shared store backing the deferred helper tasks. Omit ⇒ feature off. */
  readonly taskStore?: TaskStore;
  /**
   * Issue #560 — a caller-owned sink the deferred tool handles are appended to,
   * so the boot resume driver can re-drive their tasks. A handle is pushed once,
   * when its triple is newly registered (a rebuild that re-creates an
   * already-registered tool does not push a duplicate). Omit ⇒ no resume driving.
   */
  readonly deferredTaskToolHandles?: ResumableTaskSource[];
  /**
   * #2050 — the parent agent's live view. Absent ⇒ the slice and `built` this
   * call was handed stand in (tests, ad-hoc hydration). `undefined` from the
   * getter (agent gone) refuses every helper tool call.
   */
  readonly liveParent?: () => LiveParentView | undefined;
  /** #2050 — the parent agent's model policy; helper models must fit it. */
  readonly parentModelPolicy?: ModelPolicy;
  readonly log?: (msg: string) => void;
}

/**
 * #2050 — does the parent agent hold the capability a helper grant names?
 * Native: the agent holds the tool itself (`holdsNativeTool`). MCP: the agent
 * has an agent-level grant for the same server and tool. Evaluated per call.
 */
export function parentHoldsGrant(
  parent: LiveParentView | undefined,
  grant: ToolGrantRow,
  mcpServerName?: string,
): boolean {
  if (!parent) return false;
  if (grant.toolKind === 'native') return parent.holdsNativeTool(grant.toolRef);
  return (
    grant.mcpServerId !== null &&
    mcpGrantHeldBy(parent.toolGrants, grant.mcpServerId, grant.toolRef, mcpServerName)
  );
}

/** Names a helper's `ask_<name>` must not take: the agent's other tools. */
function reservedToolNamesOf(built: DomainToolHost): ReadonlySet<string> {
  const domain = (built.agentRuntime.listDomainTools?.() ?? [])
    .filter((t) => t.helper === undefined)
    .map((t) => t.name);
  return new Set([...domain, ...(built.agentRuntime.listNativeToolNames?.() ?? [])]);
}

interface RequiredToolContract {
  readonly contract: string;
  readonly description?: string;
}

/** Lenient parse of a skill's `requires_tools` frontmatter (issue #456). The
 *  field is author-declared third-party data: anything malformed is dropped,
 *  never thrown on. */
export function parseRequiresTools(frontmatter: Record<string, unknown>): RequiredToolContract[] {
  const raw = frontmatter['requires_tools'];
  if (!Array.isArray(raw)) return [];
  const out: RequiredToolContract[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const contract = (item as Record<string, unknown>)['contract'];
    if (typeof contract !== 'string' || contract.trim() === '') continue;
    const description = (item as Record<string, unknown>)['description'];
    out.push({
      contract: contract.trim(),
      ...(typeof description === 'string' ? { description } : {}),
    });
  }
  return out;
}

/** Substitute `{key}` placeholders in a string from NON-SECRET config values
 *  (epic #459). Unknown keys are left as-is (secret values are resolved into
 *  headers at connect time; genuinely-missing ones are caught by the
 *  unconfigured-placeholder guard on Discover). */
export function substituteMcpConfig(
  value: string,
  config: Record<string, unknown> | undefined,
): string {
  if (!config) return value;
  return value.replace(/\{([^}]+)\}/g, (match, key: string) =>
    // Own keys only: `{constructor}` must not resolve to Object.prototype's.
    Object.hasOwn(config, key) && config[key] != null ? String(config[key]) : match,
  );
}

/**
 * The `{placeholder}`s of a template that no non-secret config value and no
 * stored secret fills, read from the template itself: a filled-in VALUE that
 * contains braces (a JSON argument, say) is data, not an unfilled placeholder.
 */
export function unfilledMcpPlaceholders(
  template: string,
  config: Record<string, unknown> | undefined,
  secretsSet: Readonly<Record<string, boolean>>,
): string[] {
  const out = new Set<string>();
  for (const m of template.matchAll(/\{([^}]+)\}/g)) {
    const key = m[1]!;
    const filled = config !== undefined && Object.hasOwn(config, key) && config[key] != null;
    if (!filled && secretsSet[key] !== true) out.add(m[0]);
  }
  return [...out];
}

/** Derive config fields from `{key}` placeholders in an endpoint + header values
 *  (epic #459). Preserves any existing field (keeps its label/secret/type);
 *  new placeholders default to a required non-secret string — the administrator can
 *  flip `secret` per field in the UI. Returns fields for every placeholder found. */
export function deriveMcpConfigSchema(
  endpoint: string | null,
  headers: Record<string, unknown> | undefined,
  existing: readonly McpConfigField[] = [],
): McpConfigField[] {
  const keys = new Set<string>();
  const scan = (s: string): void => {
    for (const m of s.matchAll(/\{([^}]+)\}/g)) keys.add(m[1]!);
  };
  if (endpoint) scan(endpoint);
  for (const v of Object.values(headers ?? {})) if (typeof v === 'string') scan(v);
  const byKey = new Map(existing.map((f) => [f.key, f]));
  return [...keys].map(
    (key) =>
      byKey.get(key) ?? {
        key,
        label: key,
        type: 'string' as const,
        required: true,
        secret: false,
      },
  );
}

/**
 * #2531 — the argv of a stdio command line: the stored command is split FIRST,
 * then non-secret config values are substituted into each argument. A value
 * with spaces, quotes or shell characters therefore stays exactly one
 * argument and cannot change how the command line is split; a value can no
 * longer stand for several arguments either. An argument that only the
 * substitution made empty (an optional field left blank) is dropped, as the
 * old whole-line split dropped it.
 */
export function stdioArgvFromRow(
  endpoint: string,
  config: Record<string, unknown> | undefined,
): string[] {
  return splitCommand(endpoint).flatMap((arg) => {
    const value = substituteMcpConfig(arg, config);
    return value === '' && arg !== '' ? [] : [value];
  });
}

/**
 * #2543 — the config a plugin's `ctx.mcp` call connects with. The kernel
 * builds it from the stored row with `mcpRowToConfig`, like every other call
 * path, so a plugin call and a runtime call to the same server dial the same
 * endpoint with the same headers and argv (#2531 for stdio), and the connect
 * guard checks the URL that is dialled, not the template. Nothing of the
 * plugin's own config is used but the server id: a plugin cannot supply an
 * endpoint, headers or argv.
 *
 * A row's `privacyBypass` is left out. The config field is not what decides
 * a bypass: the resolver reads the flagged server ids at dispatch time and
 * applies them to that server's own tools in a turn (`mcpPrivacyBypass.ts`,
 * `privacyBypassResolver.ts`). A plugin's `ctx.mcp` result belongs to the
 * plugin's tool and follows the plugin's own privacy mode (owner decides,
 * ADR-0092); the plugin's config simply does not carry the flag.
 *
 * `undefined`: no such server, or it is disabled; the caller refuses.
 */
export function pluginMcpConfig(
  serverId: string,
  rows: readonly McpServerRow[],
): McpServerConfig | undefined {
  const row = rows.find((candidate) => candidate.id === serverId);
  if (!row || row.status === 'disabled') return undefined;
  const { privacyBypass: _adminFlagForTurns, ...config } = mcpRowToConfig(row);
  return config;
}

/** Coerce a `mcp_servers` row into the client config the manager consumes.
 *  Non-secret `{key}` placeholders in the endpoint + headers are substituted
 *  from `row.config`; secret ones are injected as headers at connect time.
 *  A stdio row also carries its argv, split before substitution (#2531). */
export function mcpRowToConfig(row: McpServerRow): McpServerConfig {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(row.headers ?? {})) {
    if (typeof v === 'string') headers[k] = substituteMcpConfig(v, row.config);
  }
  return {
    id: row.id,
    name: row.name,
    transport: row.transport,
    endpoint: row.endpoint ? substituteMcpConfig(row.endpoint, row.config) : row.endpoint,
    ...(row.transport === 'stdio' && row.endpoint
      ? { argv: stdioArgvFromRow(row.endpoint, row.config) }
      : {}),
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
    ...(row.privacyBypass ? { privacyBypass: true } : {}),
  };
}

/**
 * The production resolver: the memory handler bound to the turn that is
 * delegating to this helper right now, installed by
 * `AgentRuntime.dispatchToolInner` around the domain-tool dispatch. Outside a
 * delegation it returns `undefined` and the memory tool refuses the call.
 */
export const turnScopedMemoryResolver: HelperMemoryResolver = () =>
  turnContext.currentHelperMemoryHandler();

/**
 * Adapt a top-level native tool (handler + spec) into a helper tool.
 *
 * `resolveTurnMemory` is REQUIRED, not optional, and that is the point (#904).
 * The `memory` grant must never be served from `registry` — that entry is the
 * memory provider plugin's handler on the UNDECORATED root store, and a
 * helper dispatching through it reads and writes outside its parent agent's
 * `private:<slug>:*` subtree and, with the chat-context ACL on, outside
 * its team's and channel's tiers too. A required parameter means a new call
 * site that forgets to thread the scoped store fails `typecheck` instead of
 * silently degrading to the unscoped one — the same hardening #903 applied to
 * `dispatchTool` / `dispatchToolDeadlined` / `dispatchToolInner`.
 */
export function adaptNativeToolForHelper(
  registry: NativeToolRegistry,
  toolRef: string,
  resolveTurnMemory: HelperMemoryResolver,
): LocalHelperTool | undefined {
  // Checked BEFORE the registry lookup: `memory` must not be resolvable from
  // the process-wide registry on ANY registration shape. The two shipped
  // providers register handler-only (no `spec`), which the guard below happened
  // to drop — an accident of spec assembly, not a boundary, and one that a
  // single `register()` with a spec would have removed.
  if (toolRef === MEMORY_TOOL_NAME) {
    return createScopedMemoryHelperTool(resolveTurnMemory);
  }
  const reg = registry.get(toolRef);
  if (!reg?.handler || !reg.spec) return undefined;
  // #2319 — a model-dispatch-only tool (the credential broker) runs only in
  // the agent's own tool loop: a helper has neither the discretion egress
  // check nor read labelling, so it is never granted one.
  if (reg.modelDispatchOnly === true) return undefined;
  const handler = reg.handler;
  const tool: LocalHelperTool = {
    spec: {
      name: reg.spec.name,
      description: reg.spec.description,
      input_schema: {
        type: 'object',
        properties: reg.spec.input_schema.properties,
        required: [...(reg.spec.input_schema.required ?? [])],
      },
    },
    handle: (input: unknown) => handler(input),
  };
  // #2511 — the Privacy Shield exempts a plugin-provided tool only for its
  // provider; the helper's dispatch reads which registration this wraps.
  recordHelperToolProvider(tool, reg.agentId);
  return tool;
}

/** Resolve the discovered descriptor for a granted tool from the server row,
 *  so the DomainTool spec carries the real description + inputSchema. Falls
 *  back to a name-only descriptor (schema-less, still callable) when the
 *  server has not been re-discovered since the grant.
 *
 *  Issue #547 (W1-3): also rehydrates the persisted `outputSchema`. That is
 *  what makes the schema survive a restart — discovery may not run again for
 *  the lifetime of the process, and the structured-result sidecar reads the
 *  schema from the descriptor the adapters seed it with. */
function discoveredDescriptor(
  row: McpServerRow | undefined,
  toolRef: string,
): McpToolDescriptor {
  const tools = (row?.discoveredTools ?? []) as ReadonlyArray<Record<string, unknown>>;
  const hit = tools.find((t) => t['name'] === toolRef);
  if (hit) {
    return {
      name: toolRef,
      ...(typeof hit['description'] === 'string' ? { description: hit['description'] } : {}),
      ...(hit['inputSchema'] && typeof hit['inputSchema'] === 'object'
        ? { inputSchema: hit['inputSchema'] as Record<string, unknown> }
        : {}),
      ...(isPlainObject(hit['outputSchema'])
        ? { outputSchema: hit['outputSchema'] }
        : {}),
      ...(hit['readOnlyHint'] === true ? { readOnlyHint: true } : {}),
      // ADR-0205 — the re-send gate reads it after a restart, too.
      ...(hit['idempotentHint'] === true ? { idempotentHint: true } : {}),
    };
  }
  return { name: toolRef };
}

/**
 * #1917 — the descriptor of a granted tool the server still offers. A server
 * that was discovered and no longer lists the tool yields `undefined`: the
 * grant stays stored (the tool may come back) but is not handed to a model,
 * which would only meet the dispatch guard's "run Discover" refusal. A server
 * never discovered keeps the name-only fallback of `discoveredDescriptor`.
 */
export function offeredMcpDescriptor(
  row: McpServerRow | undefined,
  toolRef: string,
): McpToolDescriptor | undefined {
  const tools = (row?.discoveredTools ?? []) as ReadonlyArray<Record<string, unknown>>;
  const discovered = row?.lastDiscoveredAt !== null && row?.lastDiscoveredAt !== undefined;
  if (discovered && !tools.some((t) => t['name'] === toolRef)) return undefined;
  return discoveredDescriptor(row, toolRef);
}

/** True for a non-null, non-array object. Arrays are rejected: an
 *  `outputSchema` is a JSON-Schema object, and a persisted array would be
 *  corrupt data rather than a lenient variant. */
function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** `mcpNativeToolName` before its 64-char cut. */
function untruncatedMcpName(serverName: string, toolName: string): string {
  return `mcp__${serverName}__${toolName}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

/**
 * Adapt one top-level MCP tool grant into a per-agent DomainTool (epic #459
 * W0, issue #457). Composes the previously-unwired adapters: spec via
 * `mcpToolToNativeSpec`, dispatch via `mcpNativeHandler` → `McpManager.callTool`.
 * Registered on the agent's own agent runtime, NOT the process-wide
 * `NativeToolRegistry` — per-agent isolation and rebuild idempotency come from
 * the DomainTool seam (`hasDomainTool` skip guard), see the scoping decision
 * recorded on #457.
 */
export function mcpGrantToDomainTool(
  manager: McpManager,
  cfg: McpServerConfig,
  descriptor: McpToolDescriptor,
): DomainTool {
  // Issue #547 (W1-3): seed the manager's output-schema cache from this
  // descriptor. `mcpNativeHandler` only closes over a tool NAME, so without
  // this the sidecar would lose the schema on any process that never ran
  // discovery itself (i.e. every restart).
  manager.rememberToolSchema(cfg.id, descriptor);
  const spec = mcpToolToNativeSpec(cfg.name, descriptor);
  const handler = mcpNativeHandler(manager, cfg, descriptor.name);
  return {
    name: spec.name,
    spec: {
      name: spec.name,
      description: spec.description,
      // MCP schemas are JSON-Schema-shaped but looser than DomainToolSpec's
      // property map; the agent runtime forwards specs verbatim to the LLM, so
      // the structural cast is safe here.
      input_schema: spec.input_schema as DomainToolSpec['input_schema'],
    },
    domain: spec.domain ?? `mcp.${cfg.name}`,
    // Stable key for the LIVE per-server privacy-bypass / KG-ingest lookups
    // (see mcpPrivacyBypass.ts, mcpKgIngest.ts). Baked once; the decisions
    // themselves are read live.
    mcpServerId: cfg.id,
    mcpServerName: cfg.name,
    // only when the native name kept the WHOLE tool name: a 64-char cut can
    // drop the verb the fast lane's name check relies on
    ...(descriptor.readOnlyHint === true && spec.name === untruncatedMcpName(cfg.name, descriptor.name)
      ? { readOnly: true }
      : {}),
    handle: async (input: unknown) => nativeToolResultText(await handler(input)),
  };
}

/**
 * Build + register the helper DomainTools for one agent. Returns the number
 * of tools newly registered (skips names already present so it is safe to call
 * on both initial hydrate and post-rebuild).
 */
export function registerDbHelperTools(
  slice: HelperGraphSlice,
  built: DomainToolHost,
  deps: HydrateDeps,
): number {
  // Disabled servers never materialize tools — neither for helpers nor
  // top-level grants (codex W2 finding: status was ignored end to end).
  const mcpServersById = new Map<string, McpServerConfig>(
    deps.mcpServers
      .filter((r) => r.status !== 'disabled')
      .map((r) => [r.id, mcpRowToConfig(r)]),
  );
  // #2050 — the parent as it is now. Without a live getter (tests, ad-hoc
  // hydration) the slice and `built` stand in; a `built` without
  // `holdsNativeTool` leaves native grants to the plugin check below.
  const snapshotParent: LiveParentView = {
    toolGrants: slice.toolGrants,
    holdsNativeTool: (name) => built.agentRuntime.holdsNativeTool?.(name) ?? true,
  };
  const currentParent = deps.liveParent ?? ((): LiveParentView => snapshotParent);
  const parentBudget = built.agentRuntime.turnBudget?.();
  const tools: DomainTool[] =
    slice.helpers.length === 0
      ? []
      : buildHelperDomainTools(slice, {
          // #3101 — the adapter logs a dropped reasoning block only with a `log`.
          provider: createAnthropicProvider({
            client: deps.client,
            ...(deps.log ? { log: (...args: unknown[]) => deps.log?.(`[llm] ${args.map(String).join(' ')}`) } : {}),
          }),
          defaultModel: deps.defaultModel,
          // Mirrors the `HELPER_MAX_TOKENS` default in `config.ts` for the
          // callers that pass no budget at all (tests, ad-hoc hydration). Kept
          // in step with it — see #1210 for why the number is this size.
          defaultMaxTokens: deps.defaultMaxTokens ?? 16_000,
          defaultMaxIterations: deps.defaultMaxIterations ?? 8,
          ...(deps.defaultEffort !== undefined ? { defaultEffort: deps.defaultEffort } : {}),
          mcpManager: deps.mcpManager,
          mcpServersById,
          nativeTool: (ref) => {
            // #1598 — a Builder `native` grant names any registry tool; the
            // helper must not reach a plugin its parent is not assigned.
            const reg = deps.nativeToolRegistry.get(ref);
            if (
              reg &&
              built.agentRuntime.isToolGranted &&
              !built.agentRuntime.isToolGranted(ref, reg.agentId, reg.agentScope)
            ) {
              deps.log?.(
                `helperToolHydration: native grant "${ref}" refused — its plugin is not assigned to this agent runtime`,
              );
              return undefined;
            }
            return adaptNativeToolForHelper(
              deps.nativeToolRegistry,
              ref,
              turnScopedMemoryResolver,
            );
          },
          ...(deps.blockedMcpGrant ? { blockedMcpGrant: deps.blockedMcpGrant } : {}),
          // #1910 — helpers get the discovered description and schema too.
          mcpDescriptor: (serverId, toolName) =>
            offeredMcpDescriptor(
              deps.mcpServers.find((r) => r.id === serverId),
              toolName,
            ),
          // #2050 — the helper's envelope is a subset of its agent's, checked
          // when built AND on every call against the live parent.
          parentHolds: (grant) =>
            parentHoldsGrant(
              currentParent(),
              grant,
              grant.mcpServerId ? mcpServersById.get(grant.mcpServerId)?.name : undefined,
            ),
          reservedToolNames: reservedToolNamesOf(built),
          ...(parentBudget ? { parentBudget } : {}),
          ...(deps.parentModelPolicy ? { parentModelPolicy: deps.parentModelPolicy } : {}),
          ...(deps.markKernelBuilt ? { markKernelBuilt: deps.markKernelBuilt } : {}),
          ...(deps.hostIsCliProvider !== undefined
            ? { hostIsCliProvider: deps.hostIsCliProvider }
            : {}),
          ...(deps.cliModelAlias !== undefined
            ? { cliModelAlias: deps.cliModelAlias }
            : {}),
          // #1085 — a helper turn spawns the CLI like any other turn, so it
          // resolves through the same rule rather than PATH.
          resolveCliBinary: resolveClaudeCliBin,
          ...(deps.log ? { log: deps.log } : {}),
        });

  // Top-level grants (epic #459 W0, issue #457): rows with agentId set and
  // helperId null were persisted by the Builder but never materialized —
  // `buildHelperDomainTools` correctly skips them (they belong to no
  // helper bucket). Register each MCP grant as a per-agent DomainTool.
  // `toolKind='native'` top-level grants stay a no-op: native tools are
  // process-wide and already reachable by the agent runtime.
  const topLevelSeen = new Set<string>();
  for (const g of slice.toolGrants) {
    if (g.helperId !== null) continue;
    if (g.toolKind !== 'mcp' || !g.mcpServerId) continue;
    const cfg = mcpServersById.get(g.mcpServerId);
    if (!cfg) {
      deps.log?.(
        `helperToolHydration: top-level grant "${g.toolRef}" references unknown mcp server ${g.mcpServerId}, skipped`,
      );
      continue;
    }
    const toolName = mcpToolNameFromRef(g.toolRef, cfg.name);
    // #1939 — rows that normalise to the same tool are one tool.
    const key = `${g.mcpServerId} ${toolName}`;
    if (topLevelSeen.has(key)) continue;
    topLevelSeen.add(key);
    if (deps.blockedMcpGrant?.(g.mcpServerId, toolName)) {
      deps.log?.(
        `helperToolHydration: top-level mcp tool "${toolName}" on "${cfg.name}" blocked by scan-verdict policy — skipped`,
      );
      continue;
    }
    const row = deps.mcpServers.find((r) => r.id === g.mcpServerId);
    const descriptor = offeredMcpDescriptor(row, toolName);
    if (descriptor === undefined) {
      deps.log?.(
        `helperToolHydration: top-level mcp tool "${toolName}" is no longer offered by "${cfg.name}" — skipped`,
      );
      continue;
    }
    tools.push(mcpGrantToDomainTool(deps.mcpManager, cfg, descriptor));
  }

  // Skill capability contracts (epic #459 W4, issue #456): working modes may
  // declare `requires_tools`; only ADMINISTRATOR-bound contracts materialize, and
  // unbound contracts fail closed (skill text attaches, capability absent).
  // Calls run with skill attribution so the audit log names the skill.
  const bindingByKey = new Map(
    (deps.skillToolBindings ?? []).map((b) => [`${b.skillId} ${b.contract}`, b]),
  );
  for (const skill of deps.workingModes ?? []) {
    for (const required of parseRequiresTools(skill.frontmatter)) {
      const binding = bindingByKey.get(`${skill.id} ${required.contract}`);
      if (!binding) {
        deps.log?.(
          `helperToolHydration: skill "${skill.slug}" contract "${required.contract}" is unbound — capability absent (fail closed)`,
        );
        continue;
      }
      const cfg = mcpServersById.get(binding.mcpServerId);
      if (!cfg) {
        deps.log?.(
          `helperToolHydration: skill "${skill.slug}" binding "${required.contract}" references unknown/disabled server ${binding.mcpServerId} — skipped`,
        );
        continue;
      }
      if (deps.blockedMcpGrant?.(binding.mcpServerId, binding.toolName)) {
        deps.log?.(
          `helperToolHydration: skill-bound mcp tool "${binding.toolName}" on "${cfg.name}" blocked by scan-verdict policy — skipped`,
        );
        continue;
      }
      const row = deps.mcpServers.find((r) => r.id === binding.mcpServerId);
      const base = mcpGrantToDomainTool(
        deps.mcpManager,
        cfg,
        discoveredDescriptor(row, binding.toolName),
      );
      const skillSlug = skill.slug;
      const skillId = skill.id;
      tools.push({
        ...base,
        handle: (input: unknown) => {
          const current = turnContext.current();
          // Bind-time consent covers "when this skill is active" — a turn
          // where a DIFFERENT (or no) working mode is active must not reach the
          // tool, even though it is registered on the agent (codex fold).
          if (current?.activeWorkingModeSkillId !== skillId) {
            return Promise.resolve(
              `Error: tool "${base.name}" is bound to skill "${skillSlug}", which is not the active working mode for this turn.`,
            );
          }
          // Attribute the call to the skill in the audit log (issue #462
          // taxonomy) while inheriting the rest of the active turn context.
          return turnContext.run(
            {
              turnId: current.turnId,
              turnDate: current.turnDate,
              ...(current.turnStartedAt ? { turnStartedAt: current.turnStartedAt } : {}),
              ...(current.turnTimeZone ? { turnTimeZone: current.turnTimeZone } : {}),
              ...(current.agentSlug ? { agentSlug: current.agentSlug } : {}),
              ...(current.privacyHandle ? { privacyHandle: current.privacyHandle } : {}),
              // W3-A — same carry-over as the plugin accessor: without it a
              // skill-bound MCP call reaches a `per_user` server with no
              // identity, audits as `unresolved` and fails closed.
              ...(current.mcpUserKey ? { mcpUserKey: current.mcpUserKey } : {}),
              // ADR-0206 — an unattended run stays unattended here.
              ...(current.mcpUnattended ? { mcpUnattended: true } : {}),
              // #2204/#2208 — the turn's graph read boundary (the box, by
              // reference) and viewer. An MCP call does not read the graph
              // today; carried so nothing inside this scope can fall into the
              // unbounded `!bound` branches of the plugin graph accessors.
              ...(current.graphReadScope ? { graphReadScope: current.graphReadScope } : {}),
              ...(current.userId ? { userId: current.userId } : {}),
              ...(current.resolvedIdariaUserId
                ? { resolvedIdariaUserId: current.resolvedIdariaUserId }
                : {}),
              ...(current.sessionScope ? { sessionScope: current.sessionScope } : {}),
              activeWorkingModeSkillId: skillId,
              mcpCallerKind: 'skill',
              mcpCallerId: skillSlug,
            },
            () => base.handle(input),
          );
        },
      });
    }
  }

  // W2-2 (issue #543) — deferred helper dispatch. For each opted-in
  // helper, register the non-blocking triple as NATIVE tools alongside the
  // blocking `ask_<slug>` DomainTool. Additive: nothing above changes, and with
  // no allowlist (or no store) this loop does not execute at all.
  const deferredNames = new Set(deps.longRunningHelperTools ?? []);
  if (deferredNames.size > 0 && deps.taskStore) {
    const taskStore = deps.taskStore;
    for (const tool of tools) {
      if (!deferredNames.has(tool.name)) continue;
      // Adapt the DomainTool back to an Askable rather than rebuilding the
      // helper: this reuses the EXACT dispatch path the blocking tool uses
      // (same LocalHelper, same domain logging, same error wrapping), so the
      // deferred and inline routes cannot drift apart.
      const handle = createLongRunningHelperTool({
        baseToolName: tool.name,
        displayName: tool.name.replace(/^ask_/, '') || tool.name,
        description: tool.spec.description,
        agent: { ask: (question, observer) => tool.handle({ question }, observer) },
        store: taskStore,
        onRunnerError: (err, taskId) => {
          deps.log?.(
            `helperToolHydration: deferred ${tool.name} task ${taskId} runner failed: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        },
      });
      let registeredNew = 0;
      for (const r of handle.registrations) {
        if (deps.nativeToolRegistry.get(r.name)) {
          deps.log?.(
            `helperToolHydration: deferred tool "${r.name}" already registered — skipped`,
          );
          continue;
        }
        deps.nativeToolRegistry.register(r.name, {
          handler: r.handler,
          spec: r.spec,
          promptDoc: r.promptDoc,
          // #1598 — the registry is kernel-wide; only THIS agent runtime may
          // see or run its deferred helper tools.
          ...(built.agentRuntime.agentId !== undefined
            ? { agentScope: built.agentRuntime.agentId }
            : {}),
        });
        registeredNew += 1;
      }
      // Issue #560 — retain the handle for the resume driver ONLY when this call
      // actually registered the triple. A later rebuild re-creates the handle but
      // skips registration (names already present); pushing it then would leave
      // the driver re-driving through a stale handle whose registrations are dead.
      if (registeredNew > 0 && deps.deferredTaskToolHandles) {
        deps.deferredTaskToolHandles.push(handle);
      }
    }
  }

  let n = 0;
  for (const t of tools) {
    if (!built.agentRuntime.hasDomainTool(t.name)) {
      built.agentRuntime.registerDomainTool(t);
      n += 1;
    } else if (t.helper !== undefined) {
      // Re-hydrating the same agent runtime finds its own helper again — fine.
      // Anything else under that name is a collision the reserved-name check
      // should have caught; never shadow it silently (#2050).
      const existing = built.agentRuntime
        .listDomainTools?.()
        .find((d) => d.name === t.name)?.helper as { helperId?: string } | undefined;
      if (existing?.helperId !== t.helper.helperId) {
        deps.log?.(
          `helperToolHydration: helper tool "${t.name}" already registered by another tool — helper not materialized (name collision)`,
        );
      }
    } else if (t.domain.startsWith('mcp.')) {
      // A fresh rebuild starts from an empty tool surface, so a hit here means
      // another tool already claimed this (sanitized, possibly truncated)
      // name — surface it instead of silently dropping the grant (codex
      // finding: collisions were invisible).
      deps.log?.(
        `helperToolHydration: mcp tool name "${t.name}" already registered — grant not materialized (name collision)`,
      );
    }
  }
  return n;
}
