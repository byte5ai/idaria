import { strict as assert } from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { describe, it } from 'node:test';

import type { ChatAgent, ChatTurnInput, SemanticAnswer } from '@idaria/channel-sdk';
import type { ChatTriageOutcome } from '../packages/harness-plugin-fast-path/src/service.js';
import { currentActingAgent } from '../packages/harness-orchestrator/src/actingAgent.js';
import { wrapChatAgentWithFastPath } from '../packages/harness-orchestrator/src/fastPathAgent.js';
import type { AgentTurnGrants } from '../packages/harness-orchestrator/src/turnContext.js';

/**
 * ADR-0393 — an agent's fast lane runs a tool before the agent's turn exists.
 * The kernel wrapper states the agent for the triage, and only for it, so the
 * tool call is checked against that agent's grant (`ctx.tools.invoke`).
 */

const MISS: ChatTriageOutcome = { kind: 'agent', reason: 'router:agent', ms: 1 };

const grantsNamed = (name: string): AgentTurnGrants & { readonly name: string } => ({
  name,
  isToolGranted: () => true,
  holdsPlugin: () => true,
});

interface Seen {
  duringTriage?: AgentTurnGrants | undefined;
  duringAgentTurn?: AgentTurnGrants | undefined;
  /** Reads the acting agent from the triage's own async context, whenever called. */
  fromTheTriage?: () => AgentTurnGrants | undefined;
}

function wrapped(grants: AgentTurnGrants | undefined, seen: Seen): ChatAgent {
  const inner = {
    chat: async (): Promise<SemanticAnswer> => {
      seen.duringAgentTurn = currentActingAgent();
      return { text: 'ok' } as SemanticAnswer;
    },
    chatStream: async function* () {},
  } as unknown as ChatAgent;
  return wrapChatAgentWithFastPath(inner, {
    fastPath: () => ({
      channelEnabled: () => true,
      triageChatTurn: async () => {
        await Promise.resolve();
        seen.duringTriage = currentActingAgent();
        seen.fromTheTriage = AsyncLocalStorage.bind(() => currentActingAgent());
        return MISS;
      },
    }),
    permittedTools: () => new Set(['odoo_query']),
    privacyGuarded: () => false,
    agentSlug: 'buchhaltung',
    ...(grants !== undefined ? { grants } : {}),
    log: () => {},
  });
}

const TURN: ChatTurnInput = { userMessage: 'How many open invoices?', sessionScope: 'http-1' } as ChatTurnInput;

describe('the fast lane states the agent it acts for', () => {
  it('for the triage, and not for the agent turn a miss hands on to', async () => {
    const grants = grantsNamed('buchhaltung');
    const seen: Seen = { duringTriage: undefined, duringAgentTurn: grantsNamed('unset') };
    await wrapped(grants, seen).chat(TURN);
    assert.equal(seen.duringTriage, grants);
    assert.equal(seen.duringAgentTurn, undefined, 'the scope ended with the triage');
    assert.equal(currentActingAgent(), undefined);
    // What the triage left running in its own context acts for nobody.
    assert.equal(seen.fromTheTriage?.(), undefined);
  });

  it('states nothing for a wrapper that was given no grant check', async () => {
    const seen: Seen = { duringTriage: grantsNamed('unset') };
    await wrapped(undefined, seen).chat(TURN);
    assert.equal(seen.duringTriage, undefined);
  });

  it('keeps concurrent triages of two agents apart', async () => {
    const a = grantsNamed('a');
    const b = grantsNamed('b');
    const seenA: Seen = {};
    const seenB: Seen = {};
    await Promise.all([wrapped(a, seenA).chat(TURN), wrapped(b, seenB).chat(TURN)]);
    assert.equal(seenA.duringTriage, a);
    assert.equal(seenB.duringTriage, b);
  });
});
