/**
 * ADR 0447 rule 9 — the CLI runtime's tool call binding answers only while
 * the kernel's record of the turn agrees with it.
 *
 * A binding made inside an agent turn answers within that same turn. Where
 * the record hides that turn (a handler a plugin started through
 * `ctx.tools.invoke`, another agent's acting scope) or names another one (a
 * nested agent turn), the binding is not read and the answer is the record's.
 * A binding made without a turn answers only while there is no turn, no
 * acting agent and no plugin-started handler.
 *
 * The binding is made by a real CLI turn (a marked `CliChatAgent` against a
 * fake CLI process); every read runs inside the context that turn hands its
 * loopback server, while the turn runs. One package instance throughout: the
 * `src` instance, with its kernel-slot writers from `kernelBootHandlesSrc.ts`
 * and its marked holders from `kernelBuiltHoldersSrc.ts`. All names are
 * fictional.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { PassThrough } from 'node:stream';

import type { NativeToolCallContext } from '@idaria/plugin-api';

import type { ChatTurnInput } from '../packages/harness-channel-sdk/src/chatAgent.js';
import { type CliChatAgentDeps } from '../packages/harness-agent-runtime/src/cliChatAgent.js';
import { runAsPluginInvokedHandler } from '../packages/harness-agent-runtime/src/kernelTurnIdentity.js';
import { currentToolCallContext } from '../packages/harness-agent-runtime/src/toolCallContext.js';
import type { AgentTurnGrants } from '../packages/harness-agent-runtime/src/turnContext.js';
import { actingAgent, openAgentTurn } from './_helpers/kernelBootHandlesSrc.js';
import { CliChatAgent } from './_helpers/kernelBuiltHoldersSrc.js';

const CLI_AGENT = 'mira';

const INPUT: ChatTurnInput = {
  userMessage: 'Was steht heute an?',
  sessionScope: 'web-binding-0447',
  userId: 'u-erika',
  origin: {
    channelType: 'teams',
    scope: { kind: 'conversation', conversationId: 'c-cli-binding' },
  },
} as ChatTurnInput;

/** The tool call context of a nested turn's record: what the record answers there. */
const NESTED_TOOL_CALL: NativeToolCallContext = {
  agentSlug: 'jonas',
  conversationId: 'c-nested',
};

const grantsNamed = (name: string): AgentTurnGrants & { readonly name: string } => ({
  name,
  isToolGranted: () => true,
  holdsPlugin: () => true,
});

type RunInTurn = <T>(fn: () => T) => T;

/** Reads taken inside the CLI turn's loopback context while the turn runs. */
type Probe = (runInTurn: RunInTurn) => Promise<void>;

function line(payload: unknown): string {
  return `${JSON.stringify(payload)}\n`;
}

/** A CLI process that answers `ok` once its input is closed. */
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
    stdout.end(line({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1 }));
    stderr.end('');
    child.exitCode = 0;
    child.emit('close', 0, null);
  });
  return child;
}

/**
 * Runs one CLI turn of {@link CLI_AGENT} (with `grants`: an agent turn of its
 * own; without: a binding made without a turn) and runs `probe` when the
 * loopback server starts, which is while the turn runs.
 */
async function runCliTurn(probe: Probe, grants?: AgentTurnGrants): Promise<void> {
  let probeError: unknown;
  let probed = false;
  const agent = new CliChatAgent({
    dispatch: { listDispatchableToolSpecs: () => [], agentSlug: CLI_AGENT } as unknown as CliChatAgentDeps['dispatch'],
    createLoopbackServer: ((opts: { runInTurnContext: RunInTurn }) => ({
      start: async () => {
        probed = true;
        try {
          await probe(opts.runInTurnContext);
        } catch (err) {
          probeError = err;
        }
        return { url: 'http://127.0.0.1:1/mcp', port: 1, bearer: 'bearer' };
      },
      stop: async () => {},
    })) as never,
    resolveCliVersion: async () => '2.1.187',
    logger: { info: () => undefined, warn: () => undefined },
    discretionTurnFields: async () => ({}),
    ...(grants !== undefined ? { agentGrants: grants } : {}),
    spawnFn: fakeChild as unknown as CliChatAgentDeps['spawnFn'],
  });
  for await (const _event of agent.chatStream(INPUT)) {
    // drain the turn
  }
  assert.ok(probed, 'the CLI turn started its loopback server');
  if (probeError !== undefined) throw probeError;
}

/** Runs `fn` inside a nested agent turn of another agent, with or without a record. */
function inNestedTurn<T>(fn: () => T, withRecord: boolean): T {
  const nested = openAgentTurn(
    grantsNamed('jonas'),
    { agentSlug: 'jonas' },
    withRecord ? { turnId: 'turn-nested', toolCall: NESTED_TOOL_CALL } : undefined,
  );
  try {
    return nested.run(fn);
  } finally {
    nested.end();
  }
}

describe('ADR 0447 rule 9 — a CLI binding made inside an agent turn', () => {
  it('answers from the binding within that same turn', async () => {
    let read: NativeToolCallContext | undefined;
    await runCliTurn(async (runInTurn) => {
      read = runInTurn(() => currentToolCallContext());
    }, grantsNamed(CLI_AGENT));
    assert.equal(read?.agentSlug, CLI_AGENT);
    assert.equal(read?.conversationId, 'c-cli-binding');
    assert.equal(read?.channelType, 'teams');
  });

  it('is not read in a handler a plugin started through ctx.tools.invoke', async () => {
    let inTurn: NativeToolCallContext | undefined;
    let inHandler: NativeToolCallContext | undefined = NESTED_TOOL_CALL;
    await runCliTurn(async (runInTurn) => {
      inTurn = runInTurn(() => currentToolCallContext());
      inHandler = runInTurn(() => runAsPluginInvokedHandler(() => currentToolCallContext()));
    }, grantsNamed(CLI_AGENT));
    assert.equal(inTurn?.agentSlug, CLI_AGENT, 'the binding answers in the turn itself');
    assert.equal(inHandler, undefined, 'the record hides the turn from the handler, and so does the binding');
  });

  it("is not read in another agent's acting scope", async () => {
    let acting: NativeToolCallContext | undefined = NESTED_TOOL_CALL;
    await runCliTurn(async (runInTurn) => {
      acting = await runInTurn(() =>
        actingAgent.run(grantsNamed('jonas'), async () => currentToolCallContext()),
      );
    }, grantsNamed(CLI_AGENT));
    assert.equal(acting, undefined, 'no record for another agent, so no binding either');
  });

  it('is read in an acting scope with the turn\'s own grant check, not with another one of the same name', async () => {
    // The acting scope is judged by its grant check, not by the agent's name.
    const own = grantsNamed(CLI_AGENT);
    let sameGrants: NativeToolCallContext | undefined;
    let otherGrants: NativeToolCallContext | undefined = NESTED_TOOL_CALL;
    await runCliTurn(async (runInTurn) => {
      sameGrants = await runInTurn(() => actingAgent.run(own, async () => currentToolCallContext()));
      otherGrants = await runInTurn(() =>
        actingAgent.run(grantsNamed(CLI_AGENT), async () => currentToolCallContext()),
      );
    }, own);
    assert.equal(sameGrants?.agentSlug, CLI_AGENT);
    assert.equal(otherGrants, undefined);
  });

  it('is not read inside a nested agent turn: the nested record answers', async () => {
    let withRecord: NativeToolCallContext | undefined;
    let withoutRecord: NativeToolCallContext | undefined = NESTED_TOOL_CALL;
    await runCliTurn(async (runInTurn) => {
      withRecord = runInTurn(() => inNestedTurn(() => currentToolCallContext(), true));
      withoutRecord = runInTurn(() => inNestedTurn(() => currentToolCallContext(), false));
    }, grantsNamed(CLI_AGENT));
    assert.deepEqual(withRecord, NESTED_TOOL_CALL, "the nested turn's record answers");
    assert.equal(withoutRecord, undefined, 'a nested turn without a record answers none');
  });
});

describe('ADR 0447 rule 9 — a CLI binding made without a turn', () => {
  it('answers while there is no turn, no acting agent and no plugin-started handler', async () => {
    let read: NativeToolCallContext | undefined;
    await runCliTurn(async (runInTurn) => {
      read = runInTurn(() => currentToolCallContext());
    });
    assert.equal(read?.agentSlug, CLI_AGENT);
    assert.equal(read?.conversationId, 'c-cli-binding');
  });

  it('is not read inside an agent turn: the record answers', async () => {
    let withRecord: NativeToolCallContext | undefined;
    let withoutRecord: NativeToolCallContext | undefined = NESTED_TOOL_CALL;
    await runCliTurn(async (runInTurn) => {
      withRecord = runInTurn(() => inNestedTurn(() => currentToolCallContext(), true));
      withoutRecord = runInTurn(() => inNestedTurn(() => currentToolCallContext(), false));
    });
    assert.deepEqual(withRecord, NESTED_TOOL_CALL);
    assert.equal(withoutRecord, undefined);
  });

  it("is not read in an acting scope or a plugin-started handler", async () => {
    let acting: NativeToolCallContext | undefined = NESTED_TOOL_CALL;
    let inHandler: NativeToolCallContext | undefined = NESTED_TOOL_CALL;
    await runCliTurn(async (runInTurn) => {
      acting = await runInTurn(() =>
        actingAgent.run(grantsNamed('jonas'), async () => currentToolCallContext()),
      );
      inHandler = runInTurn(() => runAsPluginInvokedHandler(() => currentToolCallContext()));
    });
    assert.equal(acting, undefined);
    assert.equal(inHandler, undefined);
  });
});
