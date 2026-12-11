/**
 * ADR-0393 — a turn on the subscription-CLI backend is its agent's turn like
 * an in-process one: the loopback tool dispatch of that turn runs inside it,
 * it ends with the turn, and a calling agent's turn around it never stands in
 * for the CLI agent's own.
 */

import assert from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it } from 'node:test';
import { PassThrough } from 'node:stream';

import type { ChatTurnInput } from '../packages/harness-channel-sdk/src/chatAgent.js';
import { type CliChatAgentDeps } from '../packages/harness-agent-runtime/src/cliChatAgent.js';
import {
  currentAgentTurn,
  turnContext,
  type AgentTurnGrants,
} from '../packages/harness-agent-runtime/src/turnContext.js';
import { openAgentTurn } from './_helpers/kernelBootHandlesSrc.js';
import { CliChatAgent } from './_helpers/kernelBuiltHoldersSrc.js';

const INPUT: ChatTurnInput = { userMessage: 'Was steht an?', sessionScope: 'web-1', userId: 'u1' };

const grantsNamed = (name: string): AgentTurnGrants & { readonly name: string } => ({
  name,
  isToolGranted: () => true,
  holdsPlugin: () => true,
});

function fakeChild() {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const stdin = new PassThrough();
  const child = Object.assign(new PassThrough(), {
    stdin,
    stdout,
    stderr,
    exitCode: null as number | null,
    signalCode: null as NodeJS.Signals | null,
    kill: () => true,
  });
  stdin.resume();
  stdin.on('finish', () => {
    stdout.end(
      `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1 })}\n`,
    );
    stderr.end('');
    child.exitCode = 0;
    child.emit('close', 0, null);
  });
  return child;
}

type RunInTurn = <T>(fn: () => T) => T;

interface Probe {
  /** The grant check a loopback tool call of the turn would be judged by, read while the turn runs. */
  during: AgentTurnGrants | undefined | 'not-read';
  run: RunInTurn | undefined;
}

function cliAgent(probe: Probe, opts: { grants?: AgentTurnGrants; discretion?: boolean }): CliChatAgent {
  return new CliChatAgent({
    dispatch: { listDispatchableToolSpecs: () => [], agentSlug: 'mira' } as unknown as CliChatAgentDeps['dispatch'],
    createLoopbackServer: ((serverOpts: { runInTurnContext: RunInTurn }) => {
      probe.run = serverOpts.runInTurnContext;
      return {
        // The server starts while the turn runs: what a tool call sees then.
        start: async () => {
          probe.during = serverOpts.runInTurnContext(() => currentAgentTurn()?.grants);
          return { url: 'http://127.0.0.1:1/mcp', port: 1, bearer: 'bearer' };
        },
        stop: async () => {},
      };
    }) as never,
    resolveCliVersion: async () => '2.1.187',
    logger: { info: () => undefined, warn: () => undefined },
    ...(opts.discretion === false ? {} : { discretionTurnFields: async () => ({}) }),
    ...(opts.grants !== undefined ? { agentGrants: opts.grants } : {}),
    spawnFn: fakeChild as unknown as CliChatAgentDeps['spawnFn'],
  });
}

async function runTurn(agent: CliChatAgent): Promise<void> {
  for await (const _event of agent.chatStream(INPUT)) {
    // drain
  }
}

/** Runs `fn` inside a turn of another agent, as a consultation would. */
async function insideTurnOf<T>(grants: AgentTurnGrants, fn: () => Promise<T>): Promise<T> {
  const agentTurn = openAgentTurn(grants);
  try {
    return await agentTurn.run(() =>
      turnContext.run({ turnId: 'outer', turnDate: '2026-12-07', agentSlug: 'asker' }, fn),
    );
  } finally {
    agentTurn.end();
  }
}

describe('a subscription-CLI turn that never runs still ends its agent turn', () => {
  it('when the turn is refused for want of a privacy handle', async () => {
    const grants = grantsNamed('mira');
    // Reads the agent turn from the context the privacy builder ran in.
    const captured: Array<() => AgentTurnGrants | undefined> = [];
    const agent = new CliChatAgent({
      dispatch: { listDispatchableToolSpecs: () => [], agentSlug: 'mira' } as unknown as CliChatAgentDeps['dispatch'],
      resolveCliVersion: async () => '2.1.187',
      logger: { info: () => undefined, warn: () => undefined },
      agentGrants: grants,
      // A guard is installed and builds no handle: the turn is refused.
      privacyShielded: () => true,
      turnPrivacy: () => {
        captured.push(AsyncLocalStorage.bind(() => currentAgentTurn()?.grants));
        throw new Error('no handle');
      },
      spawnFn: (() => assert.fail('a refused turn spawns nothing')) as unknown as CliChatAgentDeps['spawnFn'],
    });

    await agent.chat(INPUT);
    for await (const _event of agent.chatStream(INPUT)) {
      // drain the refusal
    }

    assert.equal(captured.length, 2, 'the privacy builder ran inside both captures');
    assert.deepEqual(
      captured.map((read) => read()),
      [undefined, undefined],
      'chat() and chatStream() ended the agent turn on the refused path',
    );
  });
});

for (const discretion of [true, false]) {
  const wiring = discretion ? 'with a scope of its own' : 'without a scope of its own';

  describe(`a subscription-CLI turn is its agent's turn (${wiring})`, () => {
    it("is the agent's turn for its loopback tool calls, and only while it runs", async () => {
      const grants = grantsNamed('mira');
      const probe: Probe = { during: 'not-read', run: undefined };
      await runTurn(cliAgent(probe, { grants, discretion }));
      assert.equal(probe.during, grants);
      assert.ok(probe.run, 'the loopback server was built');
      assert.equal(probe.run(() => currentAgentTurn()), undefined, 'it ended with the turn');
    });

    it("is its own agent's inside another agent's turn", async () => {
      const asker = grantsNamed('asker');
      const grants = grantsNamed('mira');
      const probe: Probe = { during: 'not-read', run: undefined };
      await insideTurnOf(asker, () => runTurn(cliAgent(probe, { grants, discretion })));
      assert.equal(probe.during, grants, "never the asker's");
    });

    it('without a grant check of its own (a helper) stays in the turn it was called in', async () => {
      const parent = grantsNamed('parent');
      const probe: Probe = { during: 'not-read', run: undefined };
      await insideTurnOf(parent, () => runTurn(cliAgent(probe, { discretion })));
      assert.equal(probe.during, parent, 'like an in-process helper');
      const alone: Probe = { during: 'not-read', run: undefined };
      await runTurn(cliAgent(alone, { discretion }));
      assert.equal(alone.during, undefined, 'and is nobody\'s outside any turn');
    });
  });
}
