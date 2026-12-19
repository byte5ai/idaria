/**
 * The kernel-run agent turn and the tool call context (#2043).
 *
 * The moderation engine asks the kernel to run one turn as a moderator
 * and gets the text back unposted; tools called in that turn are told, by the
 * kernel, which agent, chat, stored event and caller they serve.
 *
 * This suite is about the turn itself, as one process of the engine runs it.
 * Its authorization (the execution scope, the reservation of model calls) is
 * 'agentTurn@2' and is in `scopedAgentTurn.test.ts`.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import Anthropic from '@anthropic-ai/sdk';
import { applyAiDisclosure, resolveAiDisclosure } from '@idaria/channel-sdk';
import type { AiDisclosure, ChatAgent, ChatTurnInput } from '@idaria/channel-sdk';
import { InMemoryNudgeRegistry } from '@idaria/plugin-api';
import type {
  EntityRefBus,
  KnowledgeGraph,
  MemoryStore,
  NativeToolCallContext,
} from '@idaria/plugin-api';

import type { AgentRuntimeDeps } from '@idaria/orchestrator/dist/buildAgentRuntime.js';
import {
  currentEngineTurn,
  wrapModeratorAgent,
} from '@idaria/orchestrator/dist/moderatorAgent.js';
import { isUnattendedWork } from '@idaria/orchestrator/dist/unattendedWork.js';
import { liveTurnStartOf, type LiveTurnOrigin } from '@idaria/orchestrator/dist/liveTurns.js';
import { NativeToolRegistry } from '@idaria/orchestrator/dist/nativeToolRegistry.js';
import { buildForAgent } from '@idaria/orchestrator/dist/registry/applyDiff.js';
import type { AgentRow } from '@idaria/orchestrator/dist/registry/configStore.js';
import { getBlueprint } from '@idaria/orchestrator/dist/registry/blueprint.js';
import {
  buildToolCallContext,
  currentToolCallContext,
} from '@idaria/orchestrator/dist/toolCallContext.js';
import { turnContext } from '@idaria/orchestrator/dist/turnContext.js';
import {
  AgentTurnBudget,
  AgentTurnHistory,
  ATTENDED_INBOUND_EVENT_MS,
  createAgentTurnService,
  inboundEventIsAttended,
} from '../src/agents/agentTurnService.js';
import { InMemoryChatMessageStore } from '../src/channels/chatMessages/store.js';
import {
  CHAT,
  ENGINE,
  hubFixture,
  messageEvent,
  readAll,
} from './_helpers/chatMessagesFixture.js';
import { cliTurnToolCallContext } from './_helpers/cliToolCallBinding.js';
import { openAgentTurn, registerBlueprint, runAsEngineTurn } from './_helpers/kernelBootHandles.js';
import { ToolDispatchService } from './_helpers/kernelBuiltHolders.js';

/** The process of the engine that runs the turns of this suite. */
const PROCESS = 'moderation-7';

const RUNTIME = { model: 'm', maxTokens: 100, maxToolIterations: 4 };

function row(overrides: Partial<AgentRow> = {}): AgentRow {
  return {
    id: '00000000-0000-0000-0000-0000000000f1',
    slug: 'mara',
    name: 'mara',
    description: null,
    privacyProfile: 'default',
    status: 'enabled',
    blueprint: 'moderator',
    identityName: 'Mara',
    identityShortDescription: 'Moderates decisions.',
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

/** The context without the number of the call, which differs per dispatch. */
function withoutCallSequence(context: NativeToolCallContext | undefined): NativeToolCallContext | undefined {
  if (context === undefined) return undefined;
  const { callSequence: _callSequence, ...rest } = context;
  return rest;
}

describe('NativeToolCallContext', () => {
  function setup(): { deps: AgentRuntimeDeps; registry: NativeToolRegistry; seen: (NativeToolCallContext | undefined)[] } {
    const registry = new NativeToolRegistry();
    const seen: (NativeToolCallContext | undefined)[] = [];
    registry.register('moderation_status', {
      spec: { name: 'moderation_status', description: 's', input_schema: { type: 'object', properties: {} } },
      handler: async (_input: unknown, context?: NativeToolCallContext) => {
        seen.push(context);
        return 'ok';
      },
      agentId: ENGINE,
      domain: 'moderation',
    } as never);
    const deps = {
      client: new Anthropic({ apiKey: 'test-key' }),
      knowledgeGraph: {} as KnowledgeGraph,
      memoryStore: {} as MemoryStore,
      entityRefBus: {} as EntityRefBus,
      nativeToolRegistry: registry,
      nudgeRegistry: new InMemoryNudgeRegistry(),
      responseGuard: () => undefined,
      privacyShield: () => undefined,
    } as unknown as AgentRuntimeDeps;
    return { deps, registry, seen };
  }

  const groupTurn: ChatTurnInput = {
    userMessage: '@Mara please run a vote',
    userId: 'AAD-Anna',
    channelIdentity: { channelKind: 'teams' as never, channelUserId: 'AAD-Anna' },
    origin: {
      channelType: 'teams',
      scope: { kind: 'chat', chatId: `teams-${CHAT}` },
    },
  };

  it('is built from the turn: agent, channel, channel-native chat, caller', () => {
    assert.deepEqual(buildToolCallContext('mara', groupTurn), {
      agentSlug: 'mara',
      channelType: 'teams',
      chatId: CHAT,
      callerPrincipalId: 'user:aad-anna',
      callerUserRef: { kind: 'teams', id: 'AAD-Anna' },
    });
    const viaCoreApi = buildToolCallContext('mara', {
      userMessage: 'x',
      origin: { channelType: 'slack', scope: { kind: 'chat', chatId: '@acme/slack::C123' } },
    });
    assert.deepEqual(viaCoreApi, { agentSlug: 'mara', channelType: 'slack', chatId: 'C123' });
    // A personal chat names no chat; nothing is guessed.
    assert.deepEqual(
      buildToolCallContext('mara', {
        userMessage: 'x',
        origin: { channelType: 'teams', scope: { kind: 'personal', userId: 'u1' }, principal: { kind: 'user', userId: 'u1' } },
      }),
      { agentSlug: 'mara', channelType: 'teams', callerPrincipalId: 'user:u1' },
    );
    assert.deepEqual(buildToolCallContext('mara', { userMessage: 'x' }), { agentSlug: 'mara' });
  });

  it('an engine-run turn states chat, inbound event and caller itself', () => {
    const context = runAsEngineTurn(
      {
        pluginId: ENGINE,
        toolContext: {
          channelType: 'teams',
          chatId: CHAT,
          inboundEventId: '42',
          callerPrincipalId: 'user:aad-ben',
          callerUserRef: { kind: 'teams-aad', id: 'AAD-Ben' },
        },
      },
      () => buildToolCallContext('mara', groupTurn),
    );
    assert.deepEqual(context, {
      agentSlug: 'mara',
      channelType: 'teams',
      chatId: CHAT,
      inboundEventId: '42',
      callerPrincipalId: 'user:aad-ben',
      callerUserRef: { kind: 'teams-aad', id: 'AAD-Ben' },
    });
  });

  it('reaches a plugin tool handler as the second argument (in-process loop)', async () => {
    const { deps, seen } = setup();
    const built = buildForAgent(row(), deps, RUNTIME, undefined, [ENGINE]);
    const agentRuntime = built.agentRuntime as unknown as {
      dispatchTool(n: string, i: unknown, o?: unknown, m?: unknown): Promise<string>;
    };
    const toolCall = buildToolCallContext('mara', groupTurn);
    // The kernel's record of the agent turn carries it, as the agent runtime
    // opens its turns.
    const turn = openAgentTurn(built.agentRuntime as never, undefined, { turnId: 't1', toolCall });
    await turn.run(() =>
      turnContext.run({ turnId: 't1', turnDate: '2026-11-18', toolCall }, () =>
        agentRuntime.dispatchTool('moderation_status', {}),
      ),
    );
    // Outside any turn the handler still learns which agent dispatched it.
    await agentRuntime.dispatchTool('moderation_status', {});
    // #2716 — a turn scope's copy without the kernel's record states nothing.
    await turnContext.run({ turnId: 't2', turnDate: '2026-11-18', toolCall }, () =>
      agentRuntime.dispatchTool('moderation_status', {}),
    );
    assert.deepEqual(seen.map(withoutCallSequence), [toolCall, { agentSlug: 'mara' }, { agentSlug: 'mara' }]);
    // Every call is numbered, later calls higher.
    const sequences = seen.map((context) => context?.callSequence);
    assert.ok(sequences.every((n) => typeof n === 'number'));
    assert.deepEqual(sequences, [...sequences].sort((x, y) => Number(x) - Number(y)));
    assert.equal(new Set(sequences).size, sequences.length);
  });

  it('reaches the handler on the subscription-CLI dispatch path too', async () => {
    const { registry, seen } = setup();
    const dispatch = new ToolDispatchService({ nativeTools: registry, agentSlug: 'mara' });
    const toolCall = buildToolCallContext('mara', groupTurn);
    // The CLI runtime restores a snapshot before a loopback dispatch; the
    // context is bound inside it (#2697: only the CLI runtime binds it).
    const runInCliTurn = await cliTurnToolCallContext('mara', groupTurn);
    await runInCliTurn(() => dispatch.dispatch('moderation_status', {}));
    await dispatch.dispatch('moderation_status', {});
    assert.deepEqual(seen.map(withoutCallSequence), [toolCall, { agentSlug: 'mara' }]);
    assert.ok(Number(seen[0]?.callSequence) < Number(seen[1]?.callSequence));
    assert.deepEqual(runInCliTurn(() => currentToolCallContext()), toolCall);
    assert.equal(currentToolCallContext(), undefined);
  });
});

describe('agentTurn service', () => {
  interface Seen {
    input: ChatTurnInput;
    origin: LiveTurnOrigin | undefined;
    engine: ReturnType<typeof currentEngineTurn>;
    toolCall: NativeToolCallContext;
    unattended: boolean;
    /** What the MCP client and the consultation checks read: the turn scope's mark. */
    scopeUnattended: boolean;
  }

  async function setup(
    options: {
      agent?: Partial<AgentRow>;
      granted?: boolean;
      isEngine?: boolean;
      perMinute?: number;
      channels?: string[];
      blueprintSettings?: (agentId: string) => Promise<Record<string, unknown>>;
      now?: () => number;
    } = {},
  ) {
    const f = hubFixture(new InMemoryChatMessageStore());
    assert.equal((await readAll(f, 'mara', CHAT, PROCESS)).outcome, 'subscribed');
    const stored = await f.hub.ingest(messageEvent({ text: 'My vote: A > C > B' }));
    assert.ok(stored);
    const seen: Seen[] = [];
    let nextAnswer: string | Error = 'Recorded for you: A > C > B.';
    let nextDisclosure: AiDisclosure | undefined;
    const inner: ChatAgent = {
      chat: (input) => {
        seen.push({
          input,
          origin: liveTurnStartOf('mara', input).origin,
          engine: currentEngineTurn(),
          toolCall: buildToolCallContext('mara', input),
          unattended: isUnattendedWork(),
          scopeUnattended: turnContext.current()?.mcpUnattended === true,
        });
        return typeof nextAnswer === 'string'
          ? Promise.resolve({ text: nextAnswer, ...(nextDisclosure ? { aiDisclosure: nextDisclosure } : {}) })
          : Promise.reject(nextAnswer);
      },
      chatStream: (() => undefined) as never,
    };
    const agent = row(options.agent);
    // The real refusal gate in front of the fake model: an engine turn must pass it.
    const bundleAgent = agent.blueprint === 'moderator' ? wrapModeratorAgent(inner, { agentSlug: 'mara' }) : inner;
    const entry = {
      agent,
      plugins: options.granted === false ? [] : [{ pluginId: ENGINE, enabled: true }],
      built: { bundle: { agent: bundleAgent } },
    };
    const guarded = createAgentTurnService({
      engineTurns: runAsEngineTurn,
      getRegistry: () =>
        ({
          get: (slug: string) => (slug === 'mara' ? entry : undefined),
          channelTypesWithBot: () => options.channels ?? ['teams'],
        }) as never,
      ...(options.blueprintSettings ? { blueprintSettings: options.blueprintSettings } : {}),
      ...(options.now ? { now: options.now } : {}),
      // The turn looks its inbound event up among the events of its process.
      messages: f.hub,
      callerPluginId: ENGINE,
      isEngine: () => options.isEngine !== false,
      history: new AgentTurnHistory(),
      budget: new AgentTurnBudget(options.perMinute ?? 60),
      language: () => 'de',
    });
    const service = {
      ...guarded,
      runTurn: (request: Parameters<typeof guarded.runGuarded>[0], processId = PROCESS) =>
        guarded.runGuarded(request, processId),
    };
    const request = {
      agentSlug: 'mara',
      sessionKey: 'moderation-7',
      channelType: 'teams',
      chatId: CHAT,
      inboundEventId: stored.eventId,
      input: 'Anna wrote: My vote: A > C > B',
      engineContext: 'Step: prioritise. Recorded: Anna A > C > B. Open: 2.',
    };
    return {
      service,
      request,
      seen,
      stored,
      setAnswer: (a: string | Error, disclosure?: AiDisclosure) => {
        nextAnswer = a;
        nextDisclosure = disclosure;
      },
    };
  }

  it('returns the text without the AI disclosure sentence the turn folded: the send marks it (#2043)', async () => {
    const { service, request, seen, setAnswer } = await setup();
    const disclosure = resolveAiDisclosure({ locale: 'en', assistantName: 'Mara' })!;
    const folded = applyAiDisclosure('Recorded for you: A > C > B.', { disclosure }).text;
    assert.match(folded, /generated by Mara, an AI system\.$/);
    setAnswer(folded, disclosure);
    assert.deepEqual(await service.runTurn(request), { outcome: 'completed', text: 'Recorded for you: A > C > B.' });
    // A later turn of the session, in which nothing was folded, is untouched…
    setAnswer('Two are still open.', disclosure);
    const second = await service.runTurn({ ...request, inboundEventId: undefined, input: 'Timer.' });
    assert.equal(second.outcome === 'completed' && second.text, 'Two are still open.');
    // …and the history the model sees next carries what was said, not the marking.
    assert.deepEqual(seen[1]!.input.priorTurns, [
      { userMessage: request.input, assistantAnswer: 'Recorded for you: A > C > B.' },
    ]);
  });

  it('an engine turn without an inbound event is unattended work, one with an event is not (#2603)', async () => {
    const { service, request, seen } = await setup();
    assert.equal((await service.runTurn(request)).outcome, 'completed');
    assert.equal((await service.runTurn({ ...request, inboundEventId: undefined, input: 'Timer.' })).outcome, 'completed');
    assert.deepEqual(seen.map((s) => s.unattended), [false, true]);
    // The turn scope carries it too, for readers that do not ask the record.
    assert.deepEqual(seen.map((s) => s.scopeUnattended), [false, true]);
    // ADR 0442 — and the timer turn's input is unattended: no interactive tools.
    assert.deepEqual(seen.map((s) => s.input.unattended === true), [false, true]);
  });

  it('an inbound event past the attended bound answers as unattended work, keeping its caller (#2698)', async () => {
    const late = Date.now() + ATTENDED_INBOUND_EVENT_MS + 60_000;
    const { service, request, seen, stored } = await setup({ now: () => late });
    assert.equal((await service.runTurn(request)).outcome, 'completed', 'not refused');
    assert.equal(seen[0]?.unattended, true);
    assert.equal(seen[0]?.scopeUnattended, true, 'MCP prompts are not parked, no team-lead consultation');
    assert.equal(seen[0]?.input.unattended, true, 'no interactive tools, the unattended directive');
    // Still the event the turn answers: its author stays the caller.
    assert.equal(seen[0]?.toolCall.inboundEventId, stored.eventId);
    assert.equal(seen[0]?.toolCall.callerPrincipalId, 'user:aad-anna');
  });

  it('the attended bound is measured from when the kernel stored the event (#2698)', () => {
    const receivedAt = '2026-12-09T10:00:00.000Z';
    const at = Date.parse(receivedAt);
    assert.equal(inboundEventIsAttended({ receivedAt }, at), true);
    assert.equal(inboundEventIsAttended({ receivedAt }, at + ATTENDED_INBOUND_EVENT_MS), true);
    assert.equal(inboundEventIsAttended({ receivedAt }, at + ATTENDED_INBOUND_EVENT_MS + 1), false);
    // A store clock somewhat ahead of this process's is skew, not an old event;
    // a stamp further ahead than the bound is not attended.
    assert.equal(inboundEventIsAttended({ receivedAt }, at - 60_000), true);
    assert.equal(inboundEventIsAttended({ receivedAt }, at - ATTENDED_INBOUND_EVENT_MS), true);
    assert.equal(inboundEventIsAttended({ receivedAt }, at - ATTENDED_INBOUND_EVENT_MS - 1), false);
    assert.equal(inboundEventIsAttended({ receivedAt: 'not a date' }, at), false);
  });

  it('states the moderation process as the origin of its listed turn (ADR 0376)', async () => {
    const { service, request, seen } = await setup();
    assert.equal((await service.runTurn(request)).outcome, 'completed');
    assert.deepEqual(seen[0]?.origin, { kind: 'discussion', ref: PROCESS });
  });

  it('runs one turn as the moderator and returns the text', async () => {
    const { service, request, seen, stored } = await setup();
    assert.deepEqual(await service.runTurn(request), {
      outcome: 'completed',
      text: 'Recorded for you: A > C > B.',
    });
    assert.equal(seen.length, 1);
    const { input, engine, toolCall } = seen[0]!;
    assert.equal(input.userMessage, request.input);
    assert.equal(input.extraSystemHint, request.engineContext, 'engine state rides as the turn hint, after the identity');
    assert.equal(input.sessionScope, 'moderation:mara:moderation-7');
    assert.deepEqual(input.origin, {
      channelType: 'teams',
      scope: { kind: 'chat', chatId: CHAT },
      principal: { kind: 'user', userId: 'aad-anna' },
    });
    assert.equal(input.userId, 'AAD-Anna', 'the caller is the platform-stated author of the stored event');
    assert.equal(engine?.pluginId, ENGINE);
    assert.deepEqual(toolCall, {
      agentSlug: 'mara',
      channelType: 'teams',
      chatId: CHAT,
      inboundEventId: stored.eventId,
      callerPrincipalId: 'user:aad-anna',
      callerUserRef: { kind: 'teams-aad', id: 'AAD-Anna', displayName: 'Anna Köhler' },
    });
  });

  it('turns with the same session key share history; another key starts empty', async () => {
    const { service, request, seen, setAnswer } = await setup();
    await service.runTurn(request);
    setAnswer('Two contributions are still open.');
    await service.runTurn({ ...request, inboundEventId: undefined, input: 'Timer: remind the group.' });
    await service.runTurn({ ...request, sessionKey: 'moderation-8', inboundEventId: undefined });
    assert.deepEqual(seen[0]!.input.priorTurns, []);
    assert.deepEqual(seen[1]!.input.priorTurns, [
      { userMessage: request.input, assistantAnswer: 'Recorded for you: A > C > B.' },
    ]);
    assert.deepEqual(seen[2]!.input.priorTurns, []);
    // An engine-started turn has no caller.
    assert.equal(seen[1]!.input.userId, undefined);
    assert.equal(seen[1]!.toolCall.inboundEventId, undefined);
    assert.equal(seen[1]!.toolCall.callerPrincipalId, undefined);
  });

  it('refuses a caller that is not the engine, and an agent it is not bound to', async () => {
    const notEngine = await setup({ isEngine: false });
    const a = await notEngine.service.runTurn(notEngine.request);
    assert.deepEqual([a.outcome, a.outcome === 'refused' && a.code], ['refused', 'not_bound']);

    const standard = await setup({ agent: { blueprint: 'standard' } });
    const b = await standard.service.runTurn(standard.request);
    assert.equal(b.outcome === 'refused' && b.code, 'not_bound');
    assert.match(b.outcome === 'refused' ? b.message : '', /runs moderators only/);

    const ungranted = await setup({ granted: false });
    const c = await ungranted.service.runTurn(ungranted.request);
    assert.equal(c.outcome === 'refused' && c.code, 'not_bound');

    const unknown = await setup();
    const d = await unknown.service.runTurn({ ...unknown.request, agentSlug: 'ghost' });
    assert.equal(d.outcome === 'refused' && d.code, 'unknown_agent');
    for (const s of [notEngine, standard, ungranted, unknown]) assert.equal(s.seen.length, 0);
  });

  it('refuses an inbound event that is not a stored message of this chat', async () => {
    const { service, request, seen } = await setup();
    for (const bad of [
      { inboundEventId: '999999' },
      { chatId: '19:other@thread.v2' },
    ]) {
      const outcome = await service.runTurn({ ...request, ...bad });
      assert.equal(outcome.outcome === 'refused' && outcome.code, 'unavailable');
    }
    // Another process of the same plugin did not receive the event either.
    const otherProcess = await service.runTurn(request, 'moderation-8');
    assert.equal(otherProcess.outcome === 'refused' && otherProcess.code, 'unavailable');
    const invalid = await service.runTurn({ ...request, input: '' });
    assert.equal(invalid.outcome === 'refused' && invalid.code, 'unavailable');
    assert.equal(seen.length, 0);
  });

  it('holds a turn budget per agent and minute', async () => {
    const { service, request, seen } = await setup({ perMinute: 2 });
    assert.equal((await service.runTurn(request)).outcome, 'completed');
    assert.equal((await service.runTurn(request)).outcome, 'completed');
    const third = await service.runTurn(request);
    assert.equal(third.outcome === 'refused' && third.code, 'budget_exceeded');
    assert.equal(seen.length, 2);
    let now = 0;
    const budget = new AgentTurnBudget(1, () => now);
    assert.equal(budget.tryTake('mara'), true);
    assert.equal(budget.tryTake('mara'), false);
    assert.equal(budget.tryTake('nora'), true, 'per agent');
    now = 60_001;
    assert.equal(budget.tryTake('mara'), true);
    assert.equal(new AgentTurnBudget(0).tryTake('mara'), true, '0 = no ceiling');
  });

  it('reports a failed turn instead of throwing, and keeps it out of the history', async () => {
    const { service, request, seen, setAnswer } = await setup();
    setAnswer(new Error('provider overloaded'));
    assert.deepEqual(await service.runTurn(request), { outcome: 'failed', message: 'provider overloaded' });
    setAnswer('ok');
    await service.runTurn(request);
    assert.deepEqual(seen[1]!.input.priorTurns, []);
  });

  it('getProfile answers for a bound moderator only', async () => {
    const { service } = await setup({ agent: { identityLanguage: 'en-GB' } });
    assert.deepEqual(await service.getProfile('mara'), {
      agentSlug: 'mara',
      // Deprecated in the plugin API, still answered (no major for one field).
      kind: 'moderator',
      blueprint: 'moderator',
      displayName: 'Mara',
      shortDescription: 'Moderates decisions.',
      language: 'en-GB',
      ownBotChannelTypes: ['teams'],
    });
    const platform = await setup({ agent: { identityName: null } });
    const profile = await platform.service.getProfile('mara');
    assert.equal(profile?.displayName, 'mara', 'falls back to the agent label');
    assert.equal(profile?.language, 'de', 'falls back to the installation language');
    assert.equal(await service.getProfile('ghost'), undefined);
    assert.equal(await (await setup({ isEngine: false })).service.getProfile('mara'), undefined);
    assert.equal(await (await setup({ agent: { blueprint: 'standard' } })).service.getProfile('mara'), undefined);
  });

  // #2066 — field scenario without Teams: the profile names the channels the
  // kernel routes an own bot of the moderator on, Teams or not.
  it('getProfile names an own identity on Telegram on an instance without Teams', async () => {
    const { service } = await setup({ channels: ['telegram'] });
    assert.deepEqual((await service.getProfile('mara'))?.ownBotChannelTypes, ['telegram']);
  });

  // #2066 — the moderator's own defaults reach the plugin with its profile;
  // only values that fit the blueprint's declared fields, none when unset.
  it('getProfile carries the moderator settings its blueprint declares', async () => {
    const dispose = registerBlueprint({
      ...getBlueprint('moderator')!,
      source: '@idaria/agent-facilitator',
      agentSettings: [
        {
          key: 'default_decision_method',
          type: 'enum',
          label: 'Default decision method',
          options: [
            { value: 'ranked', label: 'Ranked' },
            { value: 'consent', label: 'Consent' },
          ],
        },
        { key: 'reminder_offsets_hours', type: 'number_list', label: 'Reminders', maxItems: 10 },
      ],
    });
    try {
      const seenIds: string[] = [];
      const { service } = await setup({
        blueprintSettings: (agentId) => {
          seenIds.push(agentId);
          return Promise.resolve({
            default_decision_method: 'consent',
            reminder_offsets_hours: [48, 4],
            dropped_field: 'x',
          });
        },
      });
      const profile = await service.getProfile('mara');
      assert.deepEqual(profile?.blueprintSettings, {
        default_decision_method: 'consent',
        reminder_offsets_hours: [48, 4],
      });
      assert.equal(seenIds.length, 1);
      const unset = await (await setup({ blueprintSettings: () => Promise.resolve({}) })).service.getProfile('mara');
      assert.equal(unset?.blueprintSettings, undefined, 'nothing set = the instance settings apply');
      const failing = await (
        await setup({ blueprintSettings: () => Promise.reject(new Error('db down')) })
      ).service.getProfile('mara');
      assert.equal(failing?.blueprintSettings, undefined, 'a failed read falls back to the instance settings');
      assert.equal(failing?.agentSlug, 'mara');
    } finally {
      dispose();
    }
  });
});
