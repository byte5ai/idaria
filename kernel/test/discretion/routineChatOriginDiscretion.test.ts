/**
 * A routine created in a channel DM, through a real turn: the run carries the
 * chat the routine was created in, so it is the linked account in its own
 * one-person room, and what that person said there flows back to it.
 *
 * Without the recorded chat the run takes the raw channel id for its owner
 * and for the only reader: the account that reads the DM is not covered, and
 * the answer is refused as a whole.
 *
 * Real `AgentRuntime`, scripted model, fake retriever and stores.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { KnowledgeGraph } from '@idaria/plugin-api';

import type { ChatTurnInput, TurnOrigin } from '../../packages/harness-channel-sdk/src/index.js';
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import { type AgentRuntimeOptions } from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import { chatOriginOf } from '../../packages/harness-agent-runtime/src/chatOrigin.js';
import { readersOf, unionLabels, type LabelSet } from '../../packages/harness-agent-runtime/src/discretion/labels.js';
import type { DiscretionPort } from '../../packages/harness-agent-runtime/src/discretion/port.js';
import { scriptedModel, text } from '../_helpers/replayTurnFixture.js';
import { AgentRuntime } from '../_helpers/kernelBuiltHoldersSrc.js';

const NOTE = 'Die Rechnung von Müller & Co. über 480 € ist noch offen';
const TG_USER = 'telegram:4711';
const ACCOUNT = 'idaria-lena';

/** The DM, as the channel stated it on the creating turn (with that turn's message). */
const STATED = {
  channelType: 'telegram',
  scope: { kind: 'personal', userId: '4711' },
  chatType: 'direct',
  channelChatId: '4711',
  messageId: 'm-17',
} as const;
const CHAT = chatOriginOf(STATED) as TurnOrigin;

/** What the person said in the DM and in their web chat: read by the linked account. */
const dmLabel = { kind: 'context' as const, key: 'telegram:4711', readers: readersOf([ACCOUNT]) };
const webLabel = { kind: 'context' as const, key: `http:personal:${ACCOUNT}`, readers: readersOf([ACCOUNT]) };

interface Audit {
  readonly target?: string;
  readonly allowed: boolean;
  readonly violations: readonly string[];
}

function build(link: 'linked' | 'unlinked' = 'linked') {
  const model = scriptedModel([text(`Erinnerung: ${NOTE}.`)]);
  const audits: Audit[] = [];
  const resolved: string[] = [];
  const knowledgeGraph = new Proxy(
    {
      resolveOrCreateChannelIdentity: async (identity: { channelKind: string; channelUserId: string }) => {
        resolved.push(`${identity.channelKind}/${identity.channelUserId}`);
        return link === 'linked'
          ? { idariaUserId: ACCOUNT, linkedUserId: 'users-lena' }
          : { idariaUserId: 'cluster-4711' };
      },
    },
    { get: (target, key) => (target as Record<PropertyKey, unknown>)[key] },
  ) as unknown as KnowledgeGraph;
  const discretion: DiscretionPort = {
    declarationOf: async () => undefined,
    labelsOf: async (_kind, ids) =>
      new Map(ids.filter((id) => id === 'turn-old').map((id): [string, LabelSet] => [id, unionLabels([dmLabel, webLabel])])),
    persistLabels: async () => undefined,
    audit: (entry) => {
      audits.push(entry as unknown as Audit);
    },
  };
  const agentRuntime = new AgentRuntime({
    provider: model.provider,
    model: 'test',
    maxTokens: 1024,
    maxToolIterations: 4,
    domainTools: [],
    nativeToolRegistry: new NativeToolRegistry(),
    agentId: 'mira',
    knowledgeGraph,
    discretion,
    contextRetriever: {
      assembleForBudget: async () => ({
        text: `\n[früherer Turn] ${NOTE}`,
        included: [{ turnId: 'turn-old', score: 1, chars: 10, reason: 'fts', origin: 'fts' }],
        excluded: [],
        recalled: { plans: [], processes: [], insights: [] },
        stats: { candidatePool: 1, compactMode: false, tokensUsed: 10 },
      }),
    },
    sessionLogger: {
      log: async () => ({ turnExternalId: 'turn-new' }),
    },
  } as unknown as AgentRuntimeOptions);
  return { agentRuntime, audits, resolved };
}

/**
 * A routine run's turn: the routine's owner and session, and the origin the
 * runner states. Not marked unattended here: an unattended turn recalls
 * nothing, and the retriever stands in for what a run reads through its tools.
 */
const run = (origin?: TurnOrigin): ChatTurnInput =>
  ({
    userMessage: 'Erinnere an die offene Rechnung',
    userId: TG_USER,
    sessionScope: 'routine:r-1',
    ...(origin ? { origin } : {}),
  }) as ChatTurnInput;

describe('a channel routine runs as the same person in the chat it was created in', () => {
  it('with the recorded chat the reminder reaches the DM of the linked account', async () => {
    const { agentRuntime, audits, resolved } = build();
    const answer = await agentRuntime.chat(run(CHAT));
    assert.match(answer.text, /Müller & Co\./);
    assert.ok(resolved.includes(`telegram/${TG_USER}`), 'the sender is resolved through the channel identity');
    assert.equal(audits.some((a) => a.allowed === false), false);
  });

  it('without it the raw channel id is the only reader and the answer is refused', async () => {
    const { agentRuntime, audits } = build();
    const answer = await agentRuntime.chat(run());
    assert.equal(answer.text.includes('Müller'), false);
    assert.match(answer.text, /nicht alle hier|not everyone here/);
    const refusal = audits.find((a) => a.allowed === false);
    assert.equal(refusal?.target, `owner:${TG_USER}`);
    assert.deepEqual(
      [...(refusal?.violations ?? [])].sort(),
      [`context:http:personal:${ACCOUNT}:readers_not_covered`, 'context:telegram:4711:readers_not_covered'],
    );
  });

  it('an identity that is no longer linked does not read what the account was told', async () => {
    const { agentRuntime } = build('unlinked');
    const answer = await agentRuntime.chat(run(CHAT));
    assert.equal(answer.text.includes('Müller'), false, 'the link is read at the run, not at creation');
  });
});
