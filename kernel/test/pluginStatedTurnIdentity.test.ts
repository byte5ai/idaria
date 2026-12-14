/**
 * #2525 / #2526 / ADR-0409 — what the kernel takes from a turn a plugin
 * states. The user only from the plugin that holds the turn's channel (else
 * the kernel's, else none); never the identity of the scope the plugin calls
 * from; never `fastLaneCall`; an API-key sender only from the API channel.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatAgent, ChatTurnInput, CoreApi, IncomingTurn } from '@idaria/channel-sdk';
import { scopeWithoutIdentity, turnContext, type TurnContextValue } from '@idaria/orchestrator';

import {
  currentHandedTurn,
  handedTurnOf,
  kernelTurnUser,
  runGeneratorAsHandedTurn,
} from '../src/channels/handedTurn.js';
import { ChannelTypeClaims, scopeCoreApiToChannel } from '../src/channels/scopedCoreApi.js';
import {
  createOriginTypeCheck,
  PUBLIC_API_CHANNEL_ID,
  type PluginTurnRules,
} from '../src/channels/turnOriginGuard.js';
import { KERNEL_SERVICE_CALLER } from '../src/platform/serviceRegistry.js';

import { GRANTS_EVERYTHING } from './_helpers/kernelAgentTurn.js';
import { openAgentTurn } from './_helpers/kernelBootHandles.js';
import { chatAgentBundleFor } from './_helpers/kernelBuiltFactories.js';

const TELEGRAM = '@idaria/channel-telegram';
const IMESSAGE = '@idaria/channel-imessage';
const CANVAS_HELPER = '@idaria/ui-orchestrator';
const TOOL = '@acme/some-tool';
const CHANNEL_PLUGINS = new Set([TELEGRAM, IMESSAGE]);

const VICTIM = '4f0c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f';

function rules(kernelUser: PluginTurnRules['kernelUser'] = () => undefined): PluginTurnRules {
  return {
    mayState: createOriginTypeCheck((id) => (id === TELEGRAM ? ['telegram'] : id === IMESSAGE ? ['imessage'] : [id])),
    isChannelPlugin: (id) => CHANNEL_PLUGINS.has(id),
    kernelUser,
  };
}

interface Seen {
  readonly input: ChatTurnInput;
  readonly scope: TurnContextValue | undefined;
}

function recordingAgent(): { agent: ChatAgent; seen: Seen[] } {
  const seen: Seen[] = [];
  const agent = {
    async chat(input: ChatTurnInput) {
      seen.push({ input, scope: turnContext.current() });
      return { text: 'ok' } as never;
    },
    async *chatStream(input: ChatTurnInput) {
      seen.push({ input, scope: turnContext.current() });
    },
  } as unknown as ChatAgent;
  return { agent, seen };
}

const caller = (pluginId: string) => ({ agentId: pluginId, pluginId });

function agentFor(pluginId: string, r: PluginTurnRules = rules(), log: (m: string) => void = () => undefined) {
  const { agent, seen } = recordingAgent();
  const bundle = chatAgentBundleFor({ agent }, caller(pluginId), r, log);
  return { agent: bundle.agent, seen };
}

const turnOf = (over: Partial<ChatTurnInput> = {}): ChatTurnInput =>
  ({ userMessage: 'hi', sessionScope: 's', ...over }) as ChatTurnInput;

const telegramOrigin = { channelType: 'telegram', scope: { kind: 'personal', userId: '42' } } as ChatTurnInput['origin'];

describe('#2525 · a plugin names the user only for a channel it holds', () => {
  it('a channel plugin with its own origin keeps the user it states', async () => {
    const { agent, seen } = agentFor(TELEGRAM);
    await agent.chat(turnOf({ userId: '42', origin: telegramOrigin }));
    assert.equal(seen[0]?.input.userId, '42');
  });

  it('a channel plugin that states no origin keeps the user: the turn is its own channel\'s', async () => {
    const { agent, seen } = agentFor(IMESSAGE);
    await agent.chat(turnOf({ userId: '+4915100000' }));
    assert.equal(seen[0]?.input.userId, '+4915100000');
  });

  it('a plugin that is no channel cannot name a user, and the attempt is logged', async () => {
    const logs: string[] = [];
    const { agent, seen } = agentFor(TOOL, rules(), (m) => logs.push(m));
    await agent.chat(turnOf({ userId: VICTIM }));
    for await (const _ of agent.chatStream(turnOf({ userId: VICTIM }))) void _;
    assert.equal(seen[0]?.input.userId, undefined);
    assert.equal(seen[1]?.input.userId, undefined);
    assert.ok(logs.some((l) => /security-audit/.test(l) && l.includes(TOOL)));
    assert.ok(!logs.some((l) => l.includes(VICTIM)), 'the stated id is not logged');
  });

  it("…it gets the kernel's user of the turn it runs in instead", async () => {
    const { agent, seen } = agentFor(TOOL, rules(() => ({ userId: 'u-anna' })));
    await agent.chat(turnOf({ userId: VICTIM }));
    assert.equal(seen[0]?.input.userId, 'u-anna');
  });

  it('the canvas helper passes on the turn the dispatcher handed it, with its sender', async () => {
    const handed = handedTurnOf({ userId: 'idaria-anna' });
    const { agent, seen } = agentFor(CANVAS_HELPER, rules(() => currentHandedTurn()));
    const stream = runGeneratorAsHandedTurn(handed, async function* () {
      // what the helper does with a classic turn: hand it to chatAgent@1
      yield* agent.chatStream(turnOf({ userId: 'idaria-anna' }));
    });
    for await (const _ of stream) void _;
    assert.equal(seen[0]?.input.userId, 'idaria-anna');
    // outside the handed turn the same call names nobody
    await agent.chat(turnOf({ userId: 'idaria-anna' }));
    assert.equal(seen[1]?.input.userId, undefined);
  });

  it('a channel plugin that states a channel it does not hold loses the user with it', async () => {
    const teamsOrigin = { channelType: 'teams', scope: { kind: 'personal', userId: 'x' } } as ChatTurnInput['origin'];
    const { agent, seen } = agentFor(TELEGRAM);
    await agent.chat(turnOf({ userId: VICTIM, origin: teamsOrigin }));
    assert.equal(seen[0]?.input.origin, undefined);
    assert.equal(seen[0]?.input.userId, undefined);
  });

  it('a plugin of another kind cannot name a user with an origin of its own derived type, or a null one', async () => {
    const { agent, seen } = agentFor(TOOL);
    // the type derived from the plugin's own id passes the origin check …
    await agent.chat(turnOf({ userId: VICTIM, origin: { channelType: TOOL } as ChatTurnInput['origin'] }));
    // … and a null origin or channel identity is no channel at all
    await agent.chat(turnOf({ userId: VICTIM, origin: null as unknown as ChatTurnInput['origin'] }));
    await agent.chat(turnOf({ userId: VICTIM, channelIdentity: null as unknown as ChatTurnInput['channelIdentity'] }));
    for (const s of seen) assert.equal(s.input.userId, undefined);
  });

  it('a handed turn names nobody once its stream ended', async () => {
    let leftover: (() => ReturnType<typeof currentHandedTurn>) | undefined;
    const stream = runGeneratorAsHandedTurn(handedTurnOf({ userId: 'idaria-anna' }), async function* () {
      leftover = () => currentHandedTurn();
      assert.equal(currentHandedTurn()?.userId, 'idaria-anna');
      yield 1;
    });
    for await (const _ of stream) void _;
    assert.equal(leftover?.(), undefined);
  });

  it("the kernel's user inside an agent turn is the canonical id, never the raw channel id", async () => {
    const turn = openAgentTurn(GRANTS_EVERYTHING, {
      agentSlug: 'clara',
      userId: '29:teams-raw',
      resolvedIdariaUserId: 'idaria-anna',
    });
    assert.deepEqual(await turn.run(async () => kernelTurnUser()), { userId: 'idaria-anna' });
    const unresolved = openAgentTurn(GRANTS_EVERYTHING, { agentSlug: 'clara', userId: '29:teams-raw' });
    assert.deepEqual(await unresolved.run(async () => kernelTurnUser()), {});
    // outside an agent turn: the handed turn, while it runs
    const handed = runGeneratorAsHandedTurn(handedTurnOf({ userId: 'u', channelIdentity: { channelKind: 'teams', channelUserId: 'x' } }), async function* () {
      yield kernelTurnUser();
    });
    for await (const user of handed) assert.deepEqual(user, { userId: 'u', channelIdentity: { channelKind: 'teams', channelUserId: 'x' } });
  });

  it('the kernel itself is not wrapped', async () => {
    const { agent, seen } = recordingAgent();
    const bundle = { agent };
    assert.equal(chatAgentBundleFor(bundle, KERNEL_SERVICE_CALLER, rules(), () => undefined), bundle);
    await bundle.agent.chat(turnOf({ userId: VICTIM }));
    assert.equal(seen[0]?.input.userId, VICTIM);
  });
});

describe('#2525 · a plugin-stated turn does not inherit the identity of the plugin\'s scope', () => {
  it('drops agent, person and MCP identity of the calling scope and keeps the rest', async () => {
    const { agent, seen } = agentFor(TELEGRAM);
    const participants = { list: async () => [] } as unknown as TurnContextValue['chatParticipants'];
    const forged = {
      turnId: '',
      turnDate: '2026-12-07',
      agentSlug: 'boss',
      userId: VICTIM,
      resolvedIdariaUserId: VICTIM,
      accountUserId: 'acct-victim',
      mcpUserKey: 'sub-victim',
      chatParticipants: participants,
    } as TurnContextValue;
    await turnContext.run(forged, () => agent.chat(turnOf({ userId: '42', origin: telegramOrigin })));
    await turnContext.run(forged, async () => {
      for await (const _ of agent.chatStream(turnOf({ userId: '42', origin: telegramOrigin }))) void _;
    });
    for (const s of seen) {
      assert.equal(s.scope?.mcpUserKey, undefined);
      assert.equal(s.scope?.accountUserId, undefined);
      assert.equal(s.scope?.resolvedIdariaUserId, undefined);
      assert.equal(s.scope?.userId, undefined);
      assert.equal(s.scope?.agentSlug, undefined);
      assert.equal(s.scope?.chatParticipants, participants);
    }
  });

  it('keeps an unattended restriction of the scope or of the kernel turn (ADR-0206)', async () => {
    const { agent, seen } = agentFor(TELEGRAM);
    await turnContext.run({ turnId: '', turnDate: 'd', mcpUnattended: true, mcpUserKey: 'k' } as TurnContextValue, () =>
      agent.chat(turnOf({ userId: '42', origin: telegramOrigin })),
    );
    assert.equal(seen[0]?.scope?.mcpUnattended, true);
    assert.equal(seen[0]?.scope?.mcpUserKey, undefined);
    const turn = openAgentTurn(GRANTS_EVERYTHING, { agentSlug: 'routine-agent', mcpUnattended: true });
    assert.equal(await turn.run(async () => scopeWithoutIdentity(undefined)?.mcpUnattended), true);
  });

  it('without a calling scope there is none inside either', async () => {
    const { agent, seen } = agentFor(TELEGRAM);
    await agent.chat(turnOf({ userId: '42', origin: telegramOrigin }));
    assert.equal(seen[0]?.scope, undefined);
  });

  it("a turn inside an agent turn still runs in that agent turn's identity", async () => {
    const { agent, seen } = agentFor(TOOL, rules(() => ({ userId: 'u-anna' })));
    const turn = openAgentTurn(GRANTS_EVERYTHING, { agentSlug: 'clara', userId: 'u-anna' });
    await turn.run(() => agent.chat(turnOf()));
    assert.equal(seen[0]?.input.userId, 'u-anna');
  });
});

describe('#2526 · fastLaneCall is never taken from a plugin', () => {
  const call = { tool: 'odoo_read', input: {}, output: 'rows', reason: 'empty-result' };

  for (const pluginId of [TELEGRAM, CANVAS_HELPER, TOOL]) {
    it(`dropped for ${pluginId}`, async () => {
      const logs: string[] = [];
      const { agent, seen } = agentFor(pluginId, rules(), (m) => logs.push(m));
      await agent.chat(turnOf({ fastLaneCall: call }));
      for await (const _ of agent.chatStream(turnOf({ fastLaneCall: call }))) void _;
      assert.equal(seen[0]?.input.fastLaneCall, undefined);
      assert.equal(seen[1]?.input.fastLaneCall, undefined);
      assert.ok(logs.some((l) => /fastLaneCall/.test(l)));
    });
  }

  it("kept for the kernel's own call (the fast-lane wrapper sits below the facade)", async () => {
    const { agent, seen } = recordingAgent();
    const bundle = chatAgentBundleFor({ agent }, KERNEL_SERVICE_CALLER, rules(), () => undefined);
    await bundle.agent.chat(turnOf({ fastLaneCall: call }));
    assert.deepEqual(seen[0]?.input.fastLaneCall, call);
  });
});

describe('#2525 · CoreApi.handleTurnStream', () => {
  function scopedCore(channelId: string): { core: CoreApi; turns: IncomingTurn[]; scopes: (TurnContextValue | undefined)[] } {
    const turns: IncomingTurn[] = [];
    const scopes: (TurnContextValue | undefined)[] = [];
    const core = {
      handleTurnStream(turn: IncomingTurn) {
        return (async function* () {
          turns.push(turn);
          scopes.push(turnContext.current());
        })();
      },
    } as unknown as CoreApi;
    return { core: scopeCoreApiToChannel(core, channelId, new ChannelTypeClaims()), turns, scopes };
  }

  const apiKeyTurn = { channelId: 'x', text: 'hi', userRef: { kind: 'custom', id: 'key:0000' } } as IncomingTurn;

  it('refuses an API-key sender from any channel but the API channel', async () => {
    const { core, turns } = scopedCore(TELEGRAM);
    await assert.rejects(async () => {
      for await (const _ of core.handleTurnStream(apiKeyTurn)) void _;
    }, /API-key sender/);
    assert.equal(turns.length, 0);
  });

  it('takes it from the API channel', async () => {
    const { core, turns } = scopedCore(PUBLIC_API_CHANNEL_ID);
    for await (const _ of core.handleTurnStream(apiKeyTurn)) void _;
    assert.equal(turns[0]?.userRef.id, 'key:0000');
  });

  it('takes a custom sender of the channel itself (the UI channel)', async () => {
    const { core, turns } = scopedCore('@idaria/ui-channel');
    for await (const _ of core.handleTurnStream({ ...apiKeyTurn, userRef: { kind: 'custom', id: 'idaria-anna' } })) void _;
    assert.equal(turns[0]?.userRef.id, 'idaria-anna');
  });

  it("runs the turn without the identity of the plugin's scope", async () => {
    const { core, scopes } = scopedCore(TELEGRAM);
    const telegramTurn = { channelId: 'x', text: 'hi', userRef: { kind: 'telegram-chat', id: '42' } } as IncomingTurn;
    await turnContext.run(
      { turnId: '', turnDate: '2026-12-07', mcpUserKey: 'sub-victim', accountUserId: 'acct-victim' } as TurnContextValue,
      async () => {
        for await (const _ of core.handleTurnStream(telegramTurn)) void _;
      },
    );
    assert.equal(scopes[0]?.mcpUserKey, undefined);
    assert.equal(scopes[0]?.accountUserId, undefined);
    assert.equal(scopes[0]?.turnDate, '2026-12-07');
  });
});
