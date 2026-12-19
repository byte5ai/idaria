// #2697 / ADR 0442 — the tool call context of the subscription-CLI path is
// bound only by the CLI runtime (`cliChatAgent.ts` holds the one binder, its
// turn capture is ES-private). A test that needs a CLI tool call bound runs a
// CLI turn for that input, against a fake CLI process, and keeps the context
// the turn hands its loopback server: what a loopback tool call runs in.

import { PassThrough } from 'node:stream';

import type { ChatTurnInput } from '@idaria/channel-sdk';
import { type CliChatAgentDeps } from '@idaria/orchestrator';
import { CliChatAgent } from './kernelBuiltHolders.js';

export type RunInCliTurn = <T>(fn: () => T) => T;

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
 * Run one CLI turn of `agentSlug` for `input`; resolves to the context its loopback tool calls run in.
 * `deps` adds to the runtime's dependencies; `onListTools` runs where the turn lists its tools.
 */
export async function cliTurnToolCallContext(
  agentSlug: string,
  input: ChatTurnInput,
  deps: Partial<CliChatAgentDeps> = {},
  onListTools: () => void = () => undefined,
): Promise<RunInCliTurn> {
  let captured: RunInCliTurn | undefined;
  const agent = new CliChatAgent({
    ...deps,
    dispatch: {
      listDispatchableToolSpecs: () => {
        onListTools();
        return [];
      },
      agentSlug,
    } as unknown as CliChatAgentDeps['dispatch'],
    createLoopbackServer: ((opts: { runInTurnContext: RunInCliTurn }) => {
      captured = opts.runInTurnContext;
      return {
        start: async () => ({ url: 'http://127.0.0.1:1/mcp', port: 1, bearer: 'bearer' }),
        stop: async () => {},
      };
    }) as never,
    resolveCliVersion: async () => '2.1.187',
    logger: { info: () => undefined, warn: () => undefined },
    spawnFn: fakeChild as unknown as CliChatAgentDeps['spawnFn'],
  });
  for await (const _event of agent.chatStream(input)) {
    // drain the turn
  }
  if (!captured) throw new Error('the CLI turn built no loopback server');
  return captured;
}

/** Run `fn` with the tool call context a CLI turn of `agentSlug` binds for `input`. */
export async function inCliToolCall<T>(agentSlug: string, input: ChatTurnInput, fn: () => T): Promise<T> {
  return (await cliTurnToolCallContext(agentSlug, input))(fn);
}
