import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatAgent, ChatTurnInput, SemanticAnswer } from '@idaria/channel-sdk';
import type { ChatTriageOutcome } from '../packages/harness-plugin-fast-path/src/service.js';
import { actingAgent } from '../packages/harness-orchestrator/src/actingAgent.js';
import { wrapChatAgentWithFastPath } from '../packages/harness-orchestrator/src/fastPathAgent.js';
import { actingAgent as publishedActingAgent } from '@idaria/orchestrator';

/**
 * ADR-0393 — an agent's fast lane runs a tool before the agent's turn exists.
 * The kernel wrapper states the agent for the whole triage, so the tool call
 * is checked against that agent's grant (`ctx.tools.invoke`).
 */

const MISS: ChatTriageOutcome = { kind: 'agent', reason: 'router:agent', ms: 1 };

function wrapped(agentSlug: string | undefined, onTriage: () => void): ChatAgent {
  const inner = {
    chat: async (): Promise<SemanticAnswer> => ({ text: 'ok' }) as SemanticAnswer,
    chatStream: async function* () {},
  } as unknown as ChatAgent;
  return wrapChatAgentWithFastPath(inner, {
    fastPath: () => ({
      channelEnabled: () => true,
      triageChatTurn: async () => {
        await Promise.resolve();
        onTriage();
        return MISS;
      },
    }),
    permittedTools: () => new Set(['odoo_query']),
    privacyGuarded: () => false,
    ...(agentSlug !== undefined ? { agentSlug } : {}),
    log: () => {},
  });
}

const TURN: ChatTurnInput = { userMessage: 'How many open invoices?', sessionScope: 'http-1' } as ChatTurnInput;

describe('the fast lane states the agent it acts for', () => {
  it('for the whole triage, and not beyond it', async () => {
    let during: string | undefined = 'unset';
    await wrapped('buchhaltung', () => {
      during = actingAgent.current();
    }).chat(TURN);
    assert.equal(during, 'buchhaltung');
    assert.equal(actingAgent.current(), undefined);
  });

  it('through the one process-wide scope the plugin context reads', async () => {
    let during: string | undefined = 'unset';
    await wrapped('buchhaltung', () => {
      during = publishedActingAgent.current();
    }).chat(TURN);
    assert.equal(during, 'buchhaltung');
  });

  it('states nothing for a wrapper that knows no agent', async () => {
    let during: string | undefined = 'unset';
    await wrapped(undefined, () => {
      during = actingAgent.current();
    }).chat(TURN);
    assert.equal(during, undefined);
  });

  it('keeps concurrent triages of two agents apart', async () => {
    const seen: Array<string | undefined> = [];
    await Promise.all(
      ['a', 'b'].map((slug) =>
        wrapped(slug, () => {
          seen.push(`${slug}=${String(actingAgent.current())}`);
        }).chat(TURN),
      ),
    );
    assert.deepEqual(seen.sort(), ['a=a', 'b=b']);
  });
});
