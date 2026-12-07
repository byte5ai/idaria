/**
 * ADR-0393 — the rule behind `ctx.tools.invoke`, as a decision table.
 * The wiring into the plugin context is covered by
 * `pluginContextToolsInvokeGrants.test.ts`.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  decideToolInvoke,
  toolInvokeRefusalMessage,
  type AgentToolGrants,
  type ToolInvokeRequest,
} from '../src/platform/toolInvokeGrant.js';

const CALLER = '@acme/caller';
const OTHER = '@acme/other';

const EXECUTE = { name: 'execute', ownerPluginId: undefined, orchestratorScope: undefined };
const DELIVER_DATA = { name: 'deliver_data', ownerPluginId: undefined, orchestratorScope: undefined };
const OTHER_TOOL = { name: 'other_read', ownerPluginId: OTHER, orchestratorScope: undefined };
const OWN_TOOL = { name: 'own_read', ownerPluginId: CALLER, orchestratorScope: undefined };

function request(over: Partial<ToolInvokeRequest>): ToolInvokeRequest {
  return {
    callerPluginId: CALLER,
    callerIsSystemModule: false,
    callerDependsOn: new Set(),
    callerKernelCapabilities: new Set(),
    tool: OTHER_TOOL,
    agent: { kind: 'none' },
    ...over,
  };
}

function grants(answer: boolean, seen: unknown[][] = []): AgentToolGrants {
  return {
    isToolGranted: (...args) => {
      seen.push(args);
      return answer;
    },
  };
}

const EVERYTHING_DECLARED = {
  callerKernelCapabilities: new Set(['sandbox']),
  callerDependsOn: new Set([OTHER]),
  callerIsSystemModule: true,
};

describe("a call that runs for the kernel's ambient agent (its turn, its fast lane)", () => {
  it('asks that agent with the tool, its owner and its scope', () => {
    const seen: unknown[][] = [];
    const scoped = { name: 'helper_tool', ownerPluginId: OTHER, orchestratorScope: 'dev' };
    const decision = decideToolInvoke(
      request({ tool: scoped, agent: { kind: 'ambient', grants: grants(true, seen) } }),
    );
    assert.deepEqual(decision, { allowed: true, via: 'agent_grant' });
    assert.deepEqual(seen, [['helper_tool', OTHER, 'dev']]);
  });

  it('is refused when the agent does not hold the tool', () => {
    for (const tool of [EXECUTE, OTHER_TOOL]) {
      const decision = decideToolInvoke(request({ tool, agent: { kind: 'ambient', grants: grants(false) } }));
      assert.deepEqual(decision, { allowed: false, reason: 'agent_not_granted' }, tool.name);
    }
  });

  it('is not widened by what the manifest declares or by the plugin kind', () => {
    for (const tool of [EXECUTE, OTHER_TOOL]) {
      const decision = decideToolInvoke(
        request({ tool, agent: { kind: 'ambient', grants: grants(false) }, ...EVERYTHING_DECLARED }),
      );
      assert.deepEqual(decision, { allowed: false, reason: 'agent_not_granted' }, tool.name);
    }
  });

  it('holds the base modules only when the kernel cannot resolve the agent', () => {
    const at = (tool: ToolInvokeRequest['tool']): boolean =>
      decideToolInvoke(request({ tool, agent: { kind: 'ambient', grants: undefined }, ...EVERYTHING_DECLARED }))
        .allowed;
    assert.equal(at(DELIVER_DATA), true);
    assert.equal(at(EXECUTE), false);
    assert.equal(at(OTHER_TOOL), false);
    assert.equal(at({ ...DELIVER_DATA, orchestratorScope: 'someone' }), false);
  });
});

describe('a call for an agent the plugin names', () => {
  it("is a system module's right: that agent's grant decides", () => {
    const seen: unknown[][] = [];
    const named = (answer: boolean) =>
      decideToolInvoke(
        request({ callerIsSystemModule: true, agent: { kind: 'named', grants: grants(answer, seen) } }),
      );
    assert.deepEqual(named(true), { allowed: true, via: 'agent_grant' });
    assert.deepEqual(named(false), { allowed: false, reason: 'agent_not_granted' });
    assert.deepEqual(seen[0], ['other_read', OTHER, undefined]);
  });

  it('is refused for every other plugin, whatever the agent holds and whatever tool it is', () => {
    for (const tool of [OTHER_TOOL, EXECUTE, DELIVER_DATA, OWN_TOOL]) {
      const decision = decideToolInvoke(
        request({
          tool,
          agent: { kind: 'named', grants: grants(true) },
          callerKernelCapabilities: new Set(['sandbox']),
          callerDependsOn: new Set([OTHER]),
        }),
      );
      assert.deepEqual(decision, { allowed: false, reason: 'naming_an_agent_not_allowed' }, tool.name);
    }
  });

  it('is refused when the kernel serves no such agent, base modules included', () => {
    for (const tool of [OTHER_TOOL, EXECUTE, DELIVER_DATA]) {
      const decision = decideToolInvoke(
        request({ tool, agent: { kind: 'named', grants: undefined }, ...EVERYTHING_DECLARED }),
      );
      assert.deepEqual(decision, { allowed: false, reason: 'named_agent_unavailable' }, tool.name);
    }
  });
});

describe('a call that runs for no agent', () => {
  it('runs a base module', () => {
    assert.deepEqual(decideToolInvoke(request({ tool: DELIVER_DATA })), { allowed: true, via: 'base_module' });
  });

  it('runs a kernel capability only when the manifest declares that capability', () => {
    assert.deepEqual(decideToolInvoke(request({ tool: EXECUTE })), {
      allowed: false,
      reason: 'kernel_capability_not_declared',
    });
    assert.deepEqual(
      decideToolInvoke(request({ tool: EXECUTE, callerKernelCapabilities: new Set(['calendar']) })),
      { allowed: false, reason: 'kernel_capability_not_declared' },
    );
    assert.deepEqual(
      decideToolInvoke(request({ tool: EXECUTE, callerKernelCapabilities: new Set(['sandbox']) })),
      { allowed: true, via: 'declared' },
    );
  });

  it('refuses a kernel tool that is self-gated, unclassified or scoped to one agent', () => {
    for (const tool of [
      { name: 'credential_request', ownerPluginId: undefined, orchestratorScope: undefined },
      { name: 'some_new_kernel_tool', ownerPluginId: undefined, orchestratorScope: undefined },
      { ...DELIVER_DATA, orchestratorScope: 'dev' },
    ]) {
      assert.deepEqual(
        decideToolInvoke(request({ tool, callerKernelCapabilities: new Set(['sandbox']) })),
        { allowed: false, reason: 'kernel_tool_needs_an_agent' },
        tool.name,
      );
    }
  });

  it("runs another plugin's tool only for a declared dependant", () => {
    assert.deepEqual(decideToolInvoke(request({})), { allowed: false, reason: 'plugin_not_a_dependency' });
    assert.deepEqual(decideToolInvoke(request({ callerDependsOn: new Set([OTHER]) })), {
      allowed: true,
      via: 'declared',
    });
  });

  it('makes no exception for a system module', () => {
    const systemModule = (tool: ToolInvokeRequest['tool']) =>
      decideToolInvoke(request({ tool, callerIsSystemModule: true }));
    assert.deepEqual(systemModule(OTHER_TOOL), { allowed: false, reason: 'system_module_names_no_agent' });
    assert.deepEqual(systemModule(EXECUTE), { allowed: false, reason: 'kernel_capability_not_declared' });
    assert.deepEqual(
      decideToolInvoke(request({ callerIsSystemModule: true, callerDependsOn: new Set([OTHER]) })),
      { allowed: true, via: 'declared' },
      'a system module declares a dependency like any plugin',
    );
  });
});

describe("a plugin's own tool", () => {
  it('runs with or without an agent, whatever the agent holds', () => {
    assert.deepEqual(decideToolInvoke(request({ tool: OWN_TOOL })), { allowed: true, via: 'own_tool' });
    assert.deepEqual(
      decideToolInvoke(request({ tool: OWN_TOOL, agent: { kind: 'ambient', grants: grants(false) } })),
      { allowed: true, via: 'own_tool' },
    );
    assert.deepEqual(
      decideToolInvoke(
        request({ tool: OWN_TOOL, callerIsSystemModule: true, agent: { kind: 'named', grants: undefined } }),
      ),
      { allowed: true, via: 'own_tool' },
    );
  });
});

describe('the refusal text', () => {
  const text = (tool: string, reason: Parameters<typeof toolInvokeRefusalMessage>[2]): string =>
    toolInvokeRefusalMessage(CALLER, tool, reason);

  it('names the caller, the tool and the rule', () => {
    assert.match(
      text('execute', 'kernel_capability_not_declared'),
      /^tools\.invoke: plugin '@acme\/caller' may not invoke 'execute' .* 'sandbox' under permissions\.kernel_capabilities/,
    );
    assert.match(text('other_read', 'plugin_not_a_dependency'), /depends_on/);
    assert.match(text('execute', 'agent_not_granted'), /does not hold it/);
    assert.match(text('credential_request', 'kernel_tool_needs_an_agent'), /only for an agent/);
    assert.match(text('other_read', 'system_module_names_no_agent'), /name the agent .*options\.agentId/);
    assert.match(text('other_read', 'naming_an_agent_not_allowed'), /only a system module may name an agent/);
    assert.match(text('other_read', 'named_agent_unavailable'), /named agent is not available/);
  });
});
