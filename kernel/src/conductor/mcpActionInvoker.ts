// Conductor action step → MCP tool call.
//
// Runs in the ADMINISTRATOR trust class, exactly like the admin Control Center's
// test-call route: a Conductor workflow is administrator-authored and its routes
// share the MCP admin router's auth gate, so a workflow calling an enabled
// server's tool is the administrator calling it. There is no acting end-user in a
// run, hence only servers with the shared sign-in (`service`) are callable — `per_user` (and
// anything unknown) fails closed. A `pluginOnly` server (ADR-0418) is never
// callable here, whatever its sign-in mode. Results are plain text in the run context,
// as with every other action step.

import type {
  McpCallOptions,
  McpCallResult,
  McpServerConfig,
  McpServerRow,
} from '@idaria/orchestrator';

import { mcpActionId, parseMcpActionId } from './mcpActionId.js';

interface ActionMetadata {
  id: string;
  requiredInputs?: readonly string[];
  /** ADR 0417 — the result schema the action's capability declares (`workflowActionResult@1`). */
  outputSchema?: string;
}

export interface McpActionEntry extends ActionMetadata {
  serverName: string;
}

export type ActionCatalogEntry = string | (ActionMetadata & { serverName?: string });

export function actionCatalogId(entry: ActionCatalogEntry): string {
  return typeof entry === 'string' ? entry : entry.id;
}

/** The inputs each catalog action requires, for the publish check's `invalid_action_input`.
 *  One builder of it for the publish route and the Conductor builder (#2586). */
export function requiredActionInputsOf(
  entries: readonly ActionCatalogEntry[],
): ReadonlyMap<string, readonly string[]> {
  return new Map(entries.flatMap((entry) =>
    typeof entry === 'string' || !entry.requiredInputs?.length ? [] : [[entry.id, entry.requiredInputs] as const],
  ));
}

/** The one McpManager method we depend on. */
export interface McpCallSurface {
  callToolResult(
    cfg: McpServerConfig,
    toolName: string,
    args: Record<string, unknown>,
    replay?: undefined,
    opts?: McpCallOptions,
  ): Promise<McpCallResult>;
}

export interface McpActionInvokerDeps {
  /** Resolved per call — a disabled/removed server must bite immediately. */
  listServers: () => Promise<readonly McpServerRow[]>;
  /** undefined when MCP is not wired on this host. */
  getMcp: () => McpCallSurface | undefined;
  /** Row → connect config (the kernel passes `mcpRowToConfig`; injected so this module stays free of the hydration import graph). */
  toConfig: (row: McpServerRow) => McpServerConfig;
  /**
   * The SAME scan-verdict / disabled-server gate the agent runtime dispatch runs
   * (`mcpDispatchDenial`): a denial string blocks the call. Fail-closed on
   * unscanned pairs and unacknowledged high-risk verdicts — Conductor must not
   * be the one caller that skips the Control Center's policy.
   */
  dispatchDenial: (serverId: string, toolName: string) => string | null;
  log?: (msg: string) => void;
}

/**
 * ADR 0419 — an MCP action that did not deliver a result, with WHY as a typed
 * status: the call's own outcome (ADR 0206: `auth_required`, `failed`,
 * `tool_error`, `blocked`, `input_required`, `outcome_unknown`), or `refused`
 * when the call never left this host (server missing, disabled, not
 * set to the shared sign-in, denied by the scan policy, MCP not wired). The executor
 * reads `mcpStatus` by `name`, never by `instanceof` and never from the text.
 */
export type McpActionFailureStatus = Exclude<McpCallResult['status'], 'ok'> | 'refused';

export class McpActionError extends Error {
  readonly mcpStatus: McpActionFailureStatus;

  constructor(message: string, mcpStatus: McpActionFailureStatus) {
    super(message);
    this.name = 'McpActionError';
    this.mcpStatus = mcpStatus;
  }
}

export function createMcpActionInvoker(deps: McpActionInvokerDeps): (actionId: string, input: unknown) => Promise<string> {
  return async (actionId, input) => {
    const ref = parseMcpActionId(actionId);
    if (!ref) throw new Error(`'${actionId}' is not an mcp action id`);
    const mcp = deps.getMcp();
    if (!mcp) throw new McpActionError(`action '${actionId}': mcp is not wired on this host`, 'refused');

    const server = (await deps.listServers()).find((s) => s.id === ref.serverId);
    if (!server) throw new McpActionError(`action '${actionId}': mcp server not found`, 'refused');
    if (server.status !== 'enabled') throw new McpActionError(`action '${actionId}': mcp server disabled`, 'refused');
    // ADR-0418 — a server reserved for plugins is no Conductor action, also
    // with the shared sign-in (`service`). Checked on the live row before anything else
    // about the call; the runtime call guard refuses it a second time.
    if (server.pluginOnly === true) {
      throw new McpActionError(
        `action '${actionId}': mcp server is reserved for plugins with a granted tool list`,
        'refused',
      );
    }
    // Allowlist, not denylist: a missing/unknown sign-in mode value must not be callable.
    if (server.signInMode !== 'service') {
      throw new McpActionError(
        `action '${actionId}': mcp server requires the shared sign-in (a Conductor run has no acting user)`,
        'refused',
      );
    }

    const denial = deps.dispatchDenial(server.id, ref.toolName);
    if (denial) throw new McpActionError(`action '${actionId}': ${denial}`, 'refused');

    const args = isRecord(input) ? input : {};
    deps.log?.(`[conductor] mcp action → server '${server.name}' (${server.id}) tool '${ref.toolName}'`);
    // ADR-0206 — a run has no human: the call is unattended, so an auth
    // failure starts no OAuth flow and an `input_required` answer parks
    // nothing. Only a delivered result is a step result (#1909); the outcome
    // is read from the status, never from the text.
    const result = await mcp.callToolResult(deps.toConfig(server), ref.toolName, args, undefined, {
      unattended: true,
    });
    if (result.status !== 'ok') {
      throw new McpActionError(`action '${actionId}': ${result.text}`, result.status);
    }
    return result.text;
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Action ids for every CALLABLE MCP server's discovered tools — enabled AND
 * set to the shared sign-in, the same gate the invoker applies, so the builder's
 * missing-capability signal and the runtime can never disagree (a `per_user`
 * tool is reported missing rather than failing at run time). Defensive over
 * `discoveredTools: unknown[]` — only entries with a non-empty string `name`
 * count. Sorted for stable catalogs.
 */
export function listMcpActions(
  servers: readonly McpServerRow[],
  dispatchDenial: (serverId: string, toolName: string) => string | null = () => null,
): McpActionEntry[] {
  const out: McpActionEntry[] = [];
  for (const server of servers) {
    if (server.status !== 'enabled' || server.signInMode !== 'service') continue;
    // ADR-0418 — reserved for plugins: never offered as an action.
    if (server.pluginOnly === true) continue;
    for (const tool of server.discoveredTools) {
      const name = isRecord(tool) && typeof tool.name === 'string' ? tool.name.trim() : '';
      if (!isRecord(tool) || name.length === 0) continue;
      // Catalog == what the invoker would run: a verdict-blocked or unscanned tool is reported
      // missing by the builder instead of failing at run time.
      if (dispatchDenial(server.id, name) !== null) continue;
      const required = isRecord(tool.inputSchema) ? tool.inputSchema.required : undefined;
      const requiredInputs = Array.isArray(required) ? required.filter((key): key is string => typeof key === 'string') : [];
      out.push({
        id: mcpActionId(server.id, name),
        serverName: server.name,
        ...(requiredInputs.length > 0 ? { requiredInputs } : {}),
      });
    }
  }
  return out.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
