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
  type ToolInvokeTarget,
} from '../src/platform/toolInvokeGrant.js';

const CALLER = '@acme/caller';
const OTHER = '@acme/other';

const kernelTool = (name: string, over: Partial<ToolInvokeTarget> = {}): ToolInvokeTarget => ({
  name,
  ownerPluginId: undefined,
  orchestratorScope: undefined,
  boundToAgentInstance: false,
  ...over,
});
const EXECUTE = kernelTool('execute');
const DELIVER_DATA = kernelTool('deliver_data');
const CLARIFYING_QUESTION = kernelTool('ask_user_choice', { boundToAgentInstance: true });
const OTHER_TOOL: ToolInvokeTarget = { ...kernelTool('other_read'), ownerPluginId: OTHER };
const OWN_TOOL: ToolInvokeTarget = { ...kernelTool('own_read'), ownerPluginId: CALLER };

function request(over: Partial<ToolInvokeRequest>): ToolInvokeRequest {
  return {
    callerPluginId: CALLER,
    callerIsSystemFunction: false,
    callerDependsOn: new Set(),
    tool: OTHER_TOOL,
    agent: { kind: 'none' },
    ...over,
  };
}

function grants(answer: boolean, seen: unknown[][] = [], holdsCaller = true): AgentToolGrants {
  return {
    isToolGranted: (...args) => {
      seen.push(args);
      return answer;
    },
    holdsPlugin: (pluginId) => holdsCaller && pluginId === CALLER,
  };
}

/** Everything a manifest can say in the caller's favour. */
const EVERY_DECLARATION = { callerDependsOn: new Set([OTHER]), callerIsSystemFunction: true };

describe("a call that runs in an agent's turn", () => {
  it('asks that agent with the tool, its owner and its scope', () => {
    const seen: unknown[][] = [];
    const scoped: ToolInvokeTarget = { ...OTHER_TOOL, name: 'helper_tool', orchestratorScope: 'dev' };
    const decision = decideToolInvoke(
      request({ tool: scoped, agent: { kind: 'turn', grants: grants(true, seen) } }),
    );
    assert.deepEqual(decision, { allowed: true, via: 'agent_grant' });
    assert.deepEqual(seen, [['helper_tool', OTHER, 'dev']]);
  });

  it('is refused when the agent does not hold the tool, whatever the manifest declares', () => {
    for (const tool of [EXECUTE, DELIVER_DATA, OTHER_TOOL]) {
      for (const declared of [{}, EVERY_DECLARATION]) {
        const decision = decideToolInvoke(
          request({ tool, agent: { kind: 'turn', grants: grants(false) }, ...declared }),
        );
        assert.deepEqual(decision, { allowed: false, reason: 'agent_not_granted' }, tool.name);
      }
    }
  });
});

describe("a turn lends its agent's reach only to code of that agent's envelope", () => {
  const turnOfAnAgentThatDoesNotHoldTheCaller = { kind: 'turn', grants: grants(true, [], false) } as const;

  it('a plugin the agent does not hold acts on its own account, whatever the agent holds', () => {
    assert.deepEqual(decideToolInvoke(request({ tool: OTHER_TOOL, agent: turnOfAnAgentThatDoesNotHoldTheCaller })), {
      allowed: false,
      reason: 'plugin_not_a_dependency',
    });
    assert.deepEqual(decideToolInvoke(request({ tool: EXECUTE, agent: turnOfAnAgentThatDoesNotHoldTheCaller })), {
      allowed: false,
      reason: 'kernel_tool_needs_an_agent',
    });
    assert.deepEqual(
      decideToolInvoke(
        request({
          tool: OTHER_TOOL,
          agent: turnOfAnAgentThatDoesNotHoldTheCaller,
          callerDependsOn: new Set([OTHER]),
        }),
      ),
      { allowed: true, via: 'declared_dependency' },
    );
  });

  it('a system function is part of every turn it runs in', () => {
    assert.deepEqual(
      decideToolInvoke(
        request({ tool: OTHER_TOOL, agent: turnOfAnAgentThatDoesNotHoldTheCaller, callerIsSystemFunction: true }),
      ),
      { allowed: true, via: 'agent_grant' },
    );
  });
});

describe('a call kernel code states the agent for (the fast lane)', () => {
  it("is decided by that agent's grant for code of the agent's envelope", () => {
    const acting = (answer: boolean) =>
      decideToolInvoke(request({ agent: { kind: 'acting', grants: grants(answer) } }));
    assert.deepEqual(acting(true), { allowed: true, via: 'agent_grant' });
    assert.deepEqual(acting(false), { allowed: false, reason: 'agent_not_granted' });
    assert.deepEqual(
      decideToolInvoke(
        request({ callerIsSystemFunction: true, agent: { kind: 'acting', grants: grants(true, [], false) } }),
      ),
      { allowed: true, via: 'agent_grant' },
      'a system function (the fast-lane module) is part of every agent it acts for',
    );
  });

  it('lends nothing to a plugin the agent does not hold, as in a turn', () => {
    const notHeld = { kind: 'acting', grants: grants(true, [], false) } as const;
    assert.deepEqual(decideToolInvoke(request({ agent: notHeld })), {
      allowed: false,
      reason: 'plugin_not_a_dependency',
    });
    assert.deepEqual(decideToolInvoke(request({ tool: EXECUTE, agent: notHeld })), {
      allowed: false,
      reason: 'kernel_tool_needs_an_agent',
    });
  });
});

describe('a call for an agent the plugin names', () => {
  it("is a system function's right: that agent's grant decides", () => {
    const seen: unknown[][] = [];
    const named = (answer: boolean) =>
      decideToolInvoke(
        request({ callerIsSystemFunction: true, agent: { kind: 'named', grants: grants(answer, seen) } }),
      );
    assert.deepEqual(named(true), { allowed: true, via: 'agent_grant' });
    assert.deepEqual(named(false), { allowed: false, reason: 'agent_not_granted' });
    assert.deepEqual(seen[0], ['other_read', OTHER, undefined]);
  });

  it('is refused for every other plugin, whatever the agent holds and whatever tool it is', () => {
    for (const tool of [OTHER_TOOL, EXECUTE, DELIVER_DATA, CLARIFYING_QUESTION, OWN_TOOL]) {
      const decision = decideToolInvoke(
        request({ tool, agent: { kind: 'named', grants: grants(true) }, callerDependsOn: new Set([OTHER]) }),
      );
      assert.deepEqual(decision, { allowed: false, reason: 'naming_an_agent_not_allowed' }, tool.name);
    }
  });

  it('is refused when the kernel serves no such agent', () => {
    for (const tool of [OTHER_TOOL, EXECUTE, DELIVER_DATA]) {
      const decision = decideToolInvoke(
        request({ tool, agent: { kind: 'named', grants: undefined }, ...EVERY_DECLARATION }),
      );
      assert.deepEqual(decision, { allowed: false, reason: 'named_agent_unavailable' }, tool.name);
    }
  });
});

describe('a call that runs for no agent', () => {
  it('runs no kernel tool, base module or capability, for any plugin kind', () => {
    for (const tool of [
      EXECUTE,
      DELIVER_DATA,
      kernelTool('credential_request'),
      kernelTool('some_new_kernel_tool'),
      kernelTool('helper_tool', { orchestratorScope: 'dev' }),
    ]) {
      assert.deepEqual(
        decideToolInvoke(request({ tool, callerDependsOn: new Set([OTHER]) })),
        { allowed: false, reason: 'kernel_tool_needs_an_agent' },
        tool.name,
      );
      // A system function is told what it has to do instead: name the agent.
      assert.deepEqual(
        decideToolInvoke(request({ tool, ...EVERY_DECLARATION })),
        { allowed: false, reason: 'system_function_names_no_agent' },
        tool.name,
      );
    }
  });

  it("runs another plugin's tool only for a declared dependant", () => {
    assert.deepEqual(decideToolInvoke(request({})), { allowed: false, reason: 'plugin_not_a_dependency' });
    assert.deepEqual(decideToolInvoke(request({ callerDependsOn: new Set([OTHER]) })), {
      allowed: true,
      via: 'declared_dependency',
    });
  });

  it('makes no exception for a system function, and tells it what to do', () => {
    assert.deepEqual(decideToolInvoke(request({ callerIsSystemFunction: true })), {
      allowed: false,
      reason: 'system_function_names_no_agent',
    });
    assert.deepEqual(decideToolInvoke(request(EVERY_DECLARATION)), {
      allowed: true,
      via: 'declared_dependency',
    });
  });
});

describe("a kernel tool bound to one agent's own instances", () => {
  it('never runs: not for an agent that holds it, not for a named one, not without one', () => {
    for (const agent of [
      { kind: 'turn', grants: grants(true) },
      { kind: 'acting', grants: grants(true) },
      { kind: 'named', grants: grants(true) },
      { kind: 'none' },
    ] as const) {
      assert.deepEqual(
        decideToolInvoke(request({ tool: CLARIFYING_QUESTION, agent, ...EVERY_DECLARATION })),
        { allowed: false, reason: 'bound_to_the_agents_own_loop' },
        agent.kind,
      );
    }
  });
});

describe("a plugin's own tool", () => {
  it('runs with or without an agent, whatever the agent holds', () => {
    assert.deepEqual(decideToolInvoke(request({ tool: OWN_TOOL })), { allowed: true, via: 'own_tool' });
    assert.deepEqual(
      decideToolInvoke(request({ tool: OWN_TOOL, agent: { kind: 'turn', grants: grants(false) } })),
      { allowed: true, via: 'own_tool' },
    );
    assert.deepEqual(
      decideToolInvoke(
        request({ tool: OWN_TOOL, callerIsSystemFunction: true, agent: { kind: 'named', grants: undefined } }),
      ),
      { allowed: true, via: 'own_tool' },
    );
  });
});

describe('the refusal text', () => {
  const textOf = (tool: string, reason: Parameters<typeof toolInvokeRefusalMessage>[2]): string =>
    toolInvokeRefusalMessage(CALLER, tool, reason);

  it('names the caller, the tool and the rule', () => {
    assert.match(
      textOf('execute', 'kernel_tool_needs_an_agent'),
      /^tools\.invoke: plugin '@acme\/caller' may not invoke 'execute' — a kernel tool runs only for an agent/,
    );
    assert.match(textOf('other_read', 'plugin_not_a_dependency'), /depends_on/);
    assert.match(textOf('execute', 'agent_not_granted'), /does not hold it/);
    assert.match(textOf('ask_user_choice', 'bound_to_the_agents_own_loop'), /only as the agent's own tool call/);
    assert.match(textOf('other_read', 'system_function_names_no_agent'), /name the agent .*options\.agentId/);
    assert.match(textOf('other_read', 'naming_an_agent_not_allowed'), /only a system function may name an agent/);
    assert.match(textOf('other_read', 'named_agent_unavailable'), /named agent is not available/);
  });
});

describe('ADR-0407 — an operator grant of a kernel capability', () => {
  const granted = { callerOperatorKernelCapabilities: new Set(['sandbox']) };

  it('covers a kernel tool of that capability when no agent is behind the call', () => {
    assert.deepEqual(decideToolInvoke(request({ tool: EXECUTE, ...granted })), { allowed: true, via: 'operator_grant' });
    assert.deepEqual(
      decideToolInvoke(request({ tool: EXECUTE, callerIsSystemFunction: true, ...granted })),
      { allowed: true, via: 'operator_grant' },
    );
  });

  it('covers nothing else: other capabilities, base modules, agent-bound and orchestrator-scoped tools, plugin tools', () => {
    assert.equal(decideToolInvoke(request({ tool: kernelTool('list_triggers'), ...granted })).allowed, false);
    assert.equal(decideToolInvoke(request({ tool: DELIVER_DATA, ...granted })).allowed, false);
    assert.equal(decideToolInvoke(request({ tool: CLARIFYING_QUESTION, ...granted })).allowed, false);
    assert.equal(decideToolInvoke(request({ tool: kernelTool('execute', { orchestratorScope: 'x' }), ...granted })).allowed, false);
    assert.equal(decideToolInvoke(request({ tool: { ...OTHER_TOOL, name: 'execute' }, ...granted })).allowed, false);
  });

  it('does not widen a call that runs for an agent', () => {
    assert.deepEqual(
      decideToolInvoke(request({ tool: EXECUTE, agent: { kind: 'turn', grants: grants(false) }, ...granted })),
      { allowed: false, reason: 'agent_not_granted' },
    );
    assert.deepEqual(
      decideToolInvoke(request({ tool: EXECUTE, agent: { kind: 'named', grants: grants(false) }, callerIsSystemFunction: true, ...granted })),
      { allowed: false, reason: 'agent_not_granted' },
    );
  });

  it('is absent unless the kernel states it', () => {
    assert.deepEqual(decideToolInvoke(request({ tool: EXECUTE })), { allowed: false, reason: 'kernel_tool_needs_an_agent' });
  });
});
