/**
 * ADR-0415 / ADR-0409 — only the kernel attests a turn that answers a person
 * (`attestedChannelTurn.ts`): the `chatAgent@1` facade attests a turn a
 * CHANNEL plugin states for its own channel, and clears the attestation for
 * every other plugin's turn, also when that plugin calls from inside a real,
 * attested person turn. Without the attestation the kernel records no upload
 * facts, so `turnUploads@1` reads nothing in such a turn.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatAgent, ChatTurnInput } from '@idaria/channel-sdk';
import {
  attestationOf,
  currentAttestedChannelTurn,
  uploadTurnFactsOf,
  type AttestedChannelTurn,
} from '@idaria/orchestrator';

import {
  createOriginTypeCheck,
  scopeChannelOf,
  type PluginTurnRules,
} from '../src/channels/turnOriginGuard.js';
import { runGeneratorWithChannelAttestation, runWithChannelAttestation } from './_helpers/kernelBootHandles.js';
import { guardChatAgent } from './_helpers/kernelBuiltFactories.js';

const TEAMS_PLUGIN = '@idaria/channel-teams';
const OTHER_PLUGIN = '@acme/integration-expenses';

const TURN = {
  userMessage: 'hier der Beleg',
  sessionScope: 'teams-conv-1',
  channelIdentity: { channelKind: 'teams', channelUserId: 'teams-user-1' },
  origin: { channelType: 'teams', scope: { kind: 'personal', userId: 'teams-user-1' }, messageId: 'm-1' },
} as unknown as ChatTurnInput;

const rules: PluginTurnRules = {
  mayState: createOriginTypeCheck((pluginId) => (pluginId === TEAMS_PLUGIN ? ['teams'] : ['expenses'])),
  isChannelPlugin: (pluginId) => pluginId === TEAMS_PLUGIN,
  kernelUser: () => undefined,
};

/** An agent that records the attestation and the upload facts each turn starts with. */
function recordingAgent(): { agent: ChatAgent; seen: (AttestedChannelTurn | undefined)[]; facts: unknown[] } {
  const seen: (AttestedChannelTurn | undefined)[] = [];
  const facts: unknown[] = [];
  const agent = {
    async chat(input: ChatTurnInput) {
      seen.push(currentAttestedChannelTurn());
      facts.push(uploadTurnFactsOf(input, false));
      return { text: 'ok' } as never;
    },
    async *chatStream(input: ChatTurnInput) {
      seen.push(currentAttestedChannelTurn());
      facts.push(uploadTurnFactsOf(input, false));
      yield { type: 'done' } as never;
    },
  } as unknown as ChatAgent;
  return { agent, seen, facts };
}

async function drain(stream: AsyncIterable<unknown>): Promise<void> {
  for await (const _ of stream) {
    // consume
  }
}

describe('ADR-0415 · attestation of a person turn', () => {
  it('a channel plugin attests the turn it states for its own channel (chat and stream)', async () => {
    const { agent, seen, facts } = recordingAgent();
    const facade = guardChatAgent(agent, TEAMS_PLUGIN, rules, () => undefined);
    await facade.chat(TURN);
    await drain(facade.chatStream(TURN));
    assert.deepEqual(seen, [attestationOf(TURN), attestationOf(TURN)]);
    assert.ok(facts[0], 'upload facts recorded');
    assert.ok(facts[1]);
  });

  it('a plugin that is not the channel gets no attestation, also inside a real person turn', async () => {
    const { agent, seen, facts } = recordingAgent();
    const facade = guardChatAgent(agent, OTHER_PLUGIN, rules, () => undefined);
    // The plugin's tool runs inside the attested turn of the same person and room.
    await runWithChannelAttestation(attestationOf(TURN), () => facade.chat(TURN));
    await runWithChannelAttestation(attestationOf(TURN), () => drain(facade.chatStream(TURN)));
    assert.deepEqual(seen, [undefined, undefined]);
    assert.deepEqual(facts, [undefined, undefined]);
  });

  it('a channel plugin stating another channel attests nothing', async () => {
    const { agent, seen } = recordingAgent();
    const facade = guardChatAgent(agent, TEAMS_PLUGIN, rules, () => undefined);
    const foreign = {
      ...TURN,
      channelIdentity: { channelKind: 'telegram', channelUserId: 'teams-user-1' },
      origin: { ...(TURN.origin as object), channelType: 'telegram' },
    } as unknown as ChatTurnInput;
    await facade.chat(foreign);
    assert.deepEqual(seen, [undefined]);
  });

  it("a channel plugin stating another channel's room attests nothing (S4)", async () => {
    const { agent, seen } = recordingAgent();
    const facade = guardChatAgent(agent, TEAMS_PLUGIN, rules, () => undefined);
    for (const sessionScope of ['telegram:123', 'slack::C1', 'personal:teams-user-1', 'group:g-1', 'opaque-id']) {
      await facade.chat({ ...TURN, sessionScope } as unknown as ChatTurnInput);
    }
    assert.deepEqual(seen, [undefined, undefined, undefined, undefined, undefined]);
  });

  it('scopeChannelOf names the channel of every channel spelling, and none otherwise', () => {
    assert.equal(scopeChannelOf('teams-28:abc-19:conv'), 'teams');
    assert.equal(scopeChannelOf('slack:C1:1700.1'), 'slack');
    assert.equal(scopeChannelOf('telegram:-100'), 'telegram');
    assert.equal(scopeChannelOf('whatsapp::123'), 'whatsapp');
    assert.equal(scopeChannelOf('personal:teams-1'), undefined);
    assert.equal(scopeChannelOf('conductor:run-1'), undefined);
    assert.equal(scopeChannelOf('opaque'), undefined);
    assert.equal(scopeChannelOf(undefined), undefined);
  });

  it('the dispatcher helper attests every advance of the stream', async () => {
    const seen: (AttestedChannelTurn | undefined)[] = [];
    async function* turn(): AsyncGenerator<number> {
      seen.push(currentAttestedChannelTurn());
      yield 1;
      await Promise.resolve();
      seen.push(currentAttestedChannelTurn());
      yield 2;
    }
    const attestation = attestationOf(TURN);
    const out: number[] = [];
    for await (const value of runGeneratorWithChannelAttestation(attestation, turn)) out.push(value);
    assert.deepEqual(out, [1, 2]);
    assert.deepEqual(seen, [attestation, attestation]);
    assert.equal(currentAttestedChannelTurn(), undefined, 'nothing leaks out of the stream');
  });
});
