/**
 * A routine created in a channel DM, through a real turn opened the way a
 * routine run opens it (unattended, as scheduled work): the run carries the
 * chat the routine was created in, so it is the linked account in its own
 * one-person room, and what that person said there flows back to it.
 *
 * Without the recorded chat the run takes the raw channel id for its owner
 * and for the only reader: the account that reads the DM is not covered, and
 * the answer is refused as a whole.
 *
 * Real `AgentRuntime` with the audience floor installed, scripted model, a
 * tool that reads what the person said earlier, fake stores.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { InMemoryGrantStore } from '@idaria/channel-sdk';
import type { KnowledgeGraph } from '@idaria/plugin-api';

import type { ChatTurnInput, TurnOrigin } from '../../packages/harness-channel-sdk/src/index.js';
import { NativeToolRegistry } from '../../packages/harness-agent-runtime/src/nativeToolRegistry.js';
import { type AgentRuntimeOptions } from '../../packages/harness-agent-runtime/src/agentRuntime.js';
import { chatOriginOf } from '../../packages/harness-agent-runtime/src/chatOrigin.js';
import { readersOf, unionLabels } from '../../packages/harness-agent-runtime/src/discretion/labels.js';
import type { DiscretionPort } from '../../packages/harness-agent-runtime/src/discretion/port.js';
import { addTurnLabels } from '../../packages/harness-agent-runtime/src/discretion/turnLabels.js';
import { MemberBaselineGrantStore } from '../../packages/harness-agent-runtime/src/memberBaselineGrantStore.js';
import { turnContext } from '../../packages/harness-agent-runtime/src/turnContext.js';
import { runAsUnattendedWork } from '../../packages/harness-agent-runtime/src/unattendedWork.js';
import { scriptedModel, text, toolCalls } from '../_helpers/replayTurnFixture.js';
import { runWithCallAudience } from '../_helpers/kernelBootHandlesSrc.js';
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

const READ_TOOL = 'read_earlier_notes';

function build(link: 'linked' | 'unlinked' = 'linked') {
  const model = scriptedModel([toolCalls([READ_TOOL, {}]), text(`Erinnerung: ${NOTE}.`)]);
  const audits: Audit[] = [];
  // An unattended turn recalls nothing by itself: the run reads what the
  // person said earlier through a tool, with the labels that data carries.
  let reads = 0;
  const registry = new NativeToolRegistry();
  registry.register(READ_TOOL, {
    agentId: '@test/tools',
    handler: async () => {
      reads += 1;
      addTurnLabels(unionLabels([dmLabel, webLabel]));
      return NOTE;
    },
    spec: {
      name: READ_TOOL,
      description: 'reads what the person said earlier',
      input_schema: { type: 'object' as const, properties: {}, required: [] },
    } as never,
  });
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
    labelsOf: async () => new Map(),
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
    nativeToolRegistry: registry,
    agentId: 'mira',
    knowledgeGraph,
    discretion,
    // The audience floor, as a default configuration installs it.
    audienceGrants: new MemberBaselineGrantStore(new InMemoryGrantStore()),
    sessionLogger: {
      log: async () => ({ turnExternalId: 'turn-new' }),
    },
  } as unknown as AgentRuntimeOptions);
  return { agentRuntime, audits, resolved, reads: () => reads };
}

/**
 * A routine run's turn, opened as the runner opens it: the routine's owner
 * and session, the origin the runner states, marked unattended, inside a
 * fresh unattended scope and stated as scheduled work.
 */
function run(agentRuntime: AgentRuntime, origin?: TurnOrigin): Promise<{ answer: string }> {
  const input = {
    userMessage: 'Erinnere an die offene Rechnung',
    userId: TG_USER,
    sessionScope: 'routine:r-1',
    unattended: true,
    ...(origin ? { origin } : {}),
  } as ChatTurnInput;
  return runAsUnattendedWork(() =>
    turnContext.run({ turnId: '', turnDate: '2026-12-18', mcpUnattended: true }, () =>
      runWithCallAudience({ kind: 'unattended', run: 'schedule', ref: 'r-1' }, () => agentRuntime.runTurn(input)),
    ),
  );
}

describe('a channel routine runs as the same person in the chat it was created in', () => {
  it('with the recorded chat the reminder reaches the DM of the linked account', async () => {
    const { agentRuntime, audits, resolved, reads } = build();
    const result = await run(agentRuntime, CHAT);
    assert.equal(reads(), 1, 'the run used its tool with the audience floor on');
    assert.match(result.answer, /Müller & Co\./);
    assert.ok(resolved.includes(`telegram/${TG_USER}`), 'the sender is resolved through the channel identity');
    assert.equal(audits.some((a) => a.allowed === false), false);
  });

  it('without it the raw channel id is the only reader and the answer is refused', async () => {
    const { agentRuntime, audits, reads } = build();
    const result = await run(agentRuntime);
    assert.equal(reads(), 1);
    assert.equal(result.answer.includes('Müller'), false);
    assert.match(result.answer, /nicht alle hier|not everyone here/);
    const refusal = audits.find((a) => a.allowed === false);
    assert.equal(refusal?.target, `owner:${TG_USER}`);
    assert.deepEqual(
      [...(refusal?.violations ?? [])].sort(),
      [`context:http:personal:${ACCOUNT}:readers_not_covered`, 'context:telegram:4711:readers_not_covered'],
    );
  });

  it('an identity that is no longer linked does not read what the account was told', async () => {
    const { agentRuntime } = build('unlinked');
    const result = await run(agentRuntime, CHAT);
    assert.equal(result.answer.includes('Müller'), false, 'the link is read at the run, not at creation');
  });
});
