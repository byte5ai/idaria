// #2697 / ADR 0442 — the tool call context of the subscription-CLI path is
// bound only by the CLI runtime (`cliChatAgent.ts` holds the one binder). A
// test that needs a CLI tool call bound goes through that runtime too: the
// context it captures for a turn input, restored around `fn`.

import type { ChatTurnInput } from '@idaria/channel-sdk';
import { CliChatAgent } from '@idaria/orchestrator';

interface CapturedCliTurn {
  runInTurnContext<T>(fn: () => T): T;
}

/** Run `fn` with the tool call context a CLI turn of `agentSlug` binds for `input`. */
export function inCliToolCall<T>(agentSlug: string, input: ChatTurnInput, fn: () => T): T {
  const agent = new CliChatAgent({ dispatch: { agentSlug } } as never) as unknown as {
    captureTurnContext(input: ChatTurnInput): CapturedCliTurn;
  };
  return agent.captureTurnContext(input).runInTurnContext(fn);
}
