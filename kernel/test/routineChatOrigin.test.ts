/**
 * A routine created in a channel's one-to-one chat runs in that chat (a group
 * chat: `routineGroupChatRun.test.ts`): the kernel keeps
 * the chat part of the creating turn's origin on its record of the turn,
 * `manage_routine` stores it with the routine, and the runner carries it on
 * every run. Without it a channel routine runs as the raw channel id, in a
 * room nobody else reads, and an account the identity is linked to is never
 * among its readers.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { ChatTurnInput, TurnOrigin } from '@idaria/channel-sdk';
import { chatOriginOf, currentAgentTurn, turnChatOriginOf, type AgentTurnIdentity } from '@idaria/orchestrator';

import { ManageRoutineTool, type ManageRoutineContext } from '../src/plugins/routines/manageRoutineTool.js';
import { routineOrigin, type RoutineRunner } from '../src/plugins/routines/routineRunner.js';
import type { CreateRoutineInput, Routine } from '../src/plugins/routines/routineStore.js';

import { GRANTS_EVERYTHING } from './_helpers/kernelAgentTurn.js';
import { openAgentTurn, runAsConsultation } from './_helpers/kernelBootHandles.js';

const TG_USER = 'telegram:4711';
const DM: TurnOrigin = {
  channelType: 'telegram',
  scope: { kind: 'personal', userId: '4711' },
  chatType: 'direct',
  channelChatId: '4711',
};
const CHAT_REF = { kind: 'channel', channelId: 'tg', chatId: '4711' };

const ctx: ManageRoutineContext = { tenant: 't', userId: TG_USER, channel: 'telegram', chatRef: CHAT_REF };

const turn = (origin: unknown, extra: Partial<ChatTurnInput> = {}): ChatTurnInput =>
  ({ userMessage: 'hi', userId: TG_USER, origin, ...extra }) as ChatTurnInput;

describe('the chat part of an origin', () => {
  it('keeps what names the chat and drops what belongs to one message', () => {
    const stated = {
      ...DM,
      container: { kind: 'team', id: 'team-1' },
      messageId: 'm-1',
      replyToMessageId: 'm-0',
      speaker: { kind: 'telegram-chat', id: '4711', displayName: 'Lena' },
      principal: 'user:telegram-chat:4711',
      entraTenantId: 'tenant-guid',
    };
    assert.deepEqual(chatOriginOf(stated), { ...DM, container: { kind: 'team', id: 'team-1' } });
    assert.ok(Object.isFrozen(chatOriginOf(stated)));
  });

  it('keeps a group chat as a chat scope', () => {
    const group = { channelType: 'telegram', scope: { kind: 'chat', chatId: '-100', channelId: 'tg' }, chatType: 'group', channelChatId: '-100' };
    assert.deepEqual(chatOriginOf(group), group);
  });

  it('has none for the web account origin, an unknown channel type or a scope that names no chat', () => {
    assert.equal(chatOriginOf({ ...DM, channelType: 'http' }), undefined);
    assert.equal(chatOriginOf({ ...DM, channelType: 'carrier-pigeon' }), undefined);
    assert.equal(chatOriginOf({ ...DM, channelType: 'constructor' }), undefined);
    assert.equal(chatOriginOf({ ...DM, scope: { kind: 'system', origin: 'routine', id: 'r' } }), undefined);
    assert.equal(chatOriginOf({ ...DM, scope: { kind: 'unscoped', reason: 'absent' } }), undefined);
    assert.equal(chatOriginOf({ ...DM, scope: { kind: 'personal', userId: ' ' } }), undefined);
    assert.equal(chatOriginOf(null), undefined);
    assert.equal(chatOriginOf('telegram'), undefined);
  });
});

describe('the chat origin of a turn', () => {
  it('is recorded for a turn a person started in a channel', () => {
    assert.deepEqual(turnChatOriginOf(turn({ ...DM, messageId: 'm-1' }), false), DM);
  });

  it('is not recorded for an unattended turn, a turn without a sender or one without an origin', () => {
    assert.equal(turnChatOriginOf(turn(DM), true), undefined);
    assert.equal(turnChatOriginOf(turn(DM, { unattended: true }), false), undefined);
    assert.equal(turnChatOriginOf(turn(DM, { userId: '' }), false), undefined);
    assert.equal(turnChatOriginOf(turn(undefined), false), undefined);
  });

  it('is not recorded for a consultation run', async () => {
    const inside = await runAsConsultation(
      { agentSlug: 'mira' } as unknown as Parameters<typeof runAsConsultation>[0],
      async () => turnChatOriginOf(turn(DM), false),
    );
    assert.equal(inside, undefined);
  });

  it('the kernel record keeps the rebuilt chat origin, never extra fields a caller put on it', () => {
    const identity = {
      agentSlug: 'mira',
      userId: TG_USER,
      chatOrigin: { ...DM, messageId: 'm-1', speaker: { kind: 'x', id: 'y' } },
    } as unknown as AgentTurnIdentity;
    const recorded = openAgentTurn(GRANTS_EVERYTHING, identity).run(() => currentAgentTurn()?.identity?.chatOrigin);
    assert.deepEqual(recorded, DM);
    const none = openAgentTurn(GRANTS_EVERYTHING, { agentSlug: 'mira', userId: TG_USER, chatOrigin: { channelType: 'http' } } as unknown as AgentTurnIdentity)
      .run(() => currentAgentTurn()?.identity?.chatOrigin);
    assert.equal(none, undefined);
  });
});

function recordingRunner(): { runner: RoutineRunner; created: CreateRoutineInput[] } {
  const created: CreateRoutineInput[] = [];
  const runner = {
    async createRoutine(input: CreateRoutineInput): Promise<Routine> {
      created.push(input);
      const now = new Date('2026-05-06T10:00:00Z');
      return {
        id: 'routine-1',
        tenant: input.tenant,
        userId: input.userId,
        name: input.name,
        cron: input.cron,
        prompt: input.prompt,
        channel: input.channel,
        chatRef: input.chatRef,
        status: 'active',
        timeoutMs: 600_000,
        createdAt: now,
        updatedAt: now,
        lastRunAt: null,
        lastRunStatus: null,
        lastRunError: null,
        outputTemplate: null,
      };
    },
  } as unknown as RoutineRunner;
  return { runner, created };
}

const CREATE = { action: 'create', name: 'rechnung', cron: '59 19 * * *', prompt: 'Erinnere an die Rechnung' };

async function createIn(
  identity: Partial<AgentTurnIdentity> | undefined,
  context: ManageRoutineContext = ctx,
  args: Record<string, unknown> = CREATE,
): Promise<CreateRoutineInput> {
  const { runner, created } = recordingRunner();
  const tool = new ManageRoutineTool({ runner, resolveContext: () => context });
  const call = (): Promise<string> => tool.handle(args);
  const result = identity
    ? await openAgentTurn(GRANTS_EVERYTHING, { agentSlug: 'mira', ...identity } as AgentTurnIdentity).run(call)
    : await call();
  assert.doesNotMatch(result, /^Error/);
  return created[0]!;
}

describe('manage_routine create stores the chat of the creating turn', () => {
  it('from the kernel record of the turn', async () => {
    const input = await createIn({ userId: TG_USER, chatOrigin: DM });
    assert.deepEqual(input.chatOrigin, DM);
  });

  it('not without a recorded chat, and not outside an agent turn', async () => {
    assert.equal((await createIn({ userId: TG_USER })).chatOrigin, undefined);
    assert.equal((await createIn(undefined)).chatOrigin, undefined);
  });

  it('not when the record names another sender or another channel than the routine', async () => {
    assert.equal((await createIn({ userId: 'telegram:9999', chatOrigin: DM })).chatOrigin, undefined);
    assert.equal((await createIn({ userId: TG_USER, chatOrigin: { ...DM, channelType: 'slack' } })).chatOrigin, undefined);
  });

  it('not for a routine that delivers to another person', async () => {
    const input = await createIn(
      { userId: TG_USER, chatOrigin: DM },
      { ...ctx, canTargetOthers: true },
      { ...CREATE, targetEmail: 'ben@example.com' },
    );
    assert.equal(input.chatOrigin, undefined);
  });
});

describe('a routine run carries the chat it was created in', () => {
  it('a channel routine with a recorded chat runs with that origin', () => {
    assert.deepEqual(routineOrigin({ channel: 'telegram', userId: TG_USER, chatOrigin: DM }), { origin: DM });
    assert.deepEqual(routineOrigin({ channel: 'Telegram', userId: TG_USER, chatOrigin: DM }), { origin: DM });
  });

  it('without a recorded chat, without an owner or with a chat of another channel it runs without an origin', () => {
    assert.deepEqual(routineOrigin({ channel: 'telegram', userId: TG_USER, chatOrigin: null }), {});
    assert.deepEqual(routineOrigin({ channel: 'telegram', userId: TG_USER }), {});
    assert.deepEqual(routineOrigin({ channel: 'telegram', userId: '', chatOrigin: DM }), {});
    assert.deepEqual(routineOrigin({ channel: 'teams', userId: TG_USER, chatOrigin: DM }), {});
  });

  it('a web routine keeps its account origin whatever is stored', () => {
    const web = routineOrigin({ channel: 'web', userId: 'acct-lena', chatOrigin: DM });
    assert.equal(web.origin?.channelType, 'http');
  });
});
