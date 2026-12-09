/**
 * ADR 0447 rules 6–7 — the boot handles of kernel modules under `src/` that
 * keep state a kernel decision reads, taken once per test process as
 * `src/index.ts` takes them at boot. A test that needs one imports it from
 * here; a second take in the same process throws.
 */
import type { AgentGraphStore } from '@idaria/orchestrator';
import { installModelGatewayReset } from '@idaria/usage-telemetry/dist/modelCallMeter.js';

import { installAccessScopeAnswers } from '../../src/accessScopes/facade.js';
import { installPluginEgressGuard } from '../../src/platform/pluginEgressGuard.js';
import { installMcpGrantPolicy, refreshMcpGrantPolicy } from '../../src/services/mcpGrantPolicy.js';

/** The MCP grant policy's writer: binds the store, resets the policy. */
export const mcpGrantPolicy = installMcpGrantPolicy();

/** Binds `graph` as the policy's store and refreshes from it. */
export async function refreshMcpGrantPolicyFrom(graph: AgentGraphStore): Promise<void> {
  mcpGrantPolicy.bindGraph(() => graph);
  await refreshMcpGrantPolicy();
}

/** Empties the grant policy and unbinds its store. */
export const resetMcpGrantPolicyForTests = mcpGrantPolicy.reset;

/** The setter of the access-scope answers. */
export const setAccessScopeAnswers = installAccessScopeAnswers();

/** The plugin egress guard's writer: `apply` installs or updates, `reset` uninstalls. */
export const pluginEgressGuard = installPluginEgressGuard();

/** The model gateway's reset: back to the boot state (mode, halts, listeners). */
export const resetModelGatewayForTests = installModelGatewayReset();
