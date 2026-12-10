/**
 * #2552 / ADR-0409 rule 4 — `routinesIntegration@1` per calling plugin: only a
 * channel plugin that holds the channel names a routine principal, registers
 * a sender, moves a delivery ref or presses a card button for it.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { RoutineTurnInput, RoutinesIntegration } from '@idaria/plugin-api';

import { ChannelTypeClaims } from '../src/channels/scopedCoreApi.js';
import {
  RoutineChannelRefusedError,
  routinesIntegrationFor,
  type RoutineChannelRules,
} from '../src/plugins/routines/scopedRoutinesIntegration.js';

const TEAMS = '@idaria/channel-teams';
const TELEGRAM = '@idaria/channel-telegram';
const TOOL = '@acme/tool';

function fakeIntegration() {
  const calls: Array<[string, unknown]> = [];
  const integration: RoutinesIntegration = {
    captureRoutineTurn: (info) => void calls.push(['capture', info]),
    beginRoutineTurn: (info) => {
      calls.push(['begin', info]);
      return (fn) => fn();
    },
    updateRoutineConversationRef: async (id, ref) => void calls.push(['update', { id, ref }]),
    publishProactiveSend: (channel) => {
      calls.push(['publish', channel]);
      return () => undefined;
    },
    handleRoutineAction: async (input) => (calls.push(['action', input]), 'done'),
    buildRoutineSmartCardAttachment: () => ({ contentType: 'card', content: {} }),
    buildRoutineListSmartCardAttachment: () => ({ contentType: 'list', content: {} }),
  };
  return { integration, calls };
}

function setup() {
  const claims = new ChannelTypeClaims();
  claims.claim(TEAMS, 'teams');
  const kinds: Record<string, string> = { [TEAMS]: 'channel', [TELEGRAM]: 'channel', [TOOL]: 'tool' };
  const routines: Record<string, string> = { 'r-teams': 'teams', 'r-telegram': 'telegram' };
  const rules: RoutineChannelRules = {
    isChannelPlugin: (id) => kinds[id] === 'channel',
    holdsChannelType: (id, type) => claims.claim(id, type),
    routineChannelOf: async (id) => routines[id],
  };
  const { integration, calls } = fakeIntegration();
  const logs: string[] = [];
  const forPlugin = (id: string) =>
    routinesIntegrationFor(integration, { agentId: id, pluginId: id }, rules, (m) => logs.push(m));
  return { integration, calls, logs, forPlugin, claims };
}

const turn = (channel: string): RoutineTurnInput => ({
  userId: 'aad-anna',
  channel,
  conversationRef: { id: 'c1' },
  canTargetOthers: true,
});

const refused = (err: unknown): boolean => err instanceof RoutineChannelRefusedError;

describe('#2552 · routinesIntegration per calling plugin', () => {
  it('an owning channel plugin files its turns, principal and canTargetOthers included', async () => {
    const { calls, forPlugin } = setup();
    const teams = forPlugin(TEAMS);
    teams.captureRoutineTurn(turn('teams'));
    await teams.beginRoutineTurn(turn('teams'))(async () => undefined);
    assert.deepEqual(calls.map(([k]) => k), ['capture', 'begin']);
    assert.deepEqual(calls[0]![1], turn('teams'));
    assert.equal((calls[1]![1] as RoutineTurnInput).canTargetOthers, true);
    teams.publishProactiveSend('teams', async () => undefined);
    await teams.updateRoutineConversationRef('r-teams', { id: 'c2' });
    assert.equal(await teams.handleRoutineAction({ action: 'pause', id: 'r-teams', actor: {} } as never), 'done');
    assert.deepEqual(calls.map(([k]) => k).slice(2), ['publish', 'update', 'action']);
  });

  it('a channel plugin is refused for a channel another plugin holds', async () => {
    const { calls, logs, forPlugin } = setup();
    const telegram = forPlugin(TELEGRAM);
    assert.throws(() => telegram.captureRoutineTurn(turn('teams')), refused);
    assert.throws(() => telegram.beginRoutineTurn(turn('teams')), refused);
    assert.throws(() => telegram.publishProactiveSend('teams', async () => undefined), refused);
    await assert.rejects(telegram.updateRoutineConversationRef('r-teams', {}), refused);
    await assert.rejects(telegram.handleRoutineAction({ action: 'delete', id: 'r-teams', actor: {} } as never), refused);
    assert.equal(calls.length, 0);
    assert.ok(logs.every((m) => m.startsWith('[security-audit] routines:')));
    // its own channel: the first use claims the free type
    telegram.publishProactiveSend('telegram', async () => undefined);
    await telegram.handleRoutineAction({ action: 'pause', id: 'r-telegram', actor: {} } as never);
    assert.deepEqual(calls.map(([k]) => k), ['publish', 'action']);
  });

  it('a plugin of another kind is refused every member that names a channel or a routine', async () => {
    const { calls, forPlugin } = setup();
    const tool = forPlugin(TOOL);
    for (const channel of ['teams', 'acme-tool', 'telegram']) {
      assert.throws(() => tool.captureRoutineTurn(turn(channel)), refused);
      assert.throws(() => tool.beginRoutineTurn(turn(channel)), refused);
      assert.throws(() => tool.publishProactiveSend(channel, async () => undefined), refused);
    }
    await assert.rejects(tool.updateRoutineConversationRef('r-unknown', {}), refused);
    await assert.rejects(tool.handleRoutineAction({ action: 'pause', id: 'r-unknown', actor: {} } as never), refused);
    assert.equal(calls.length, 0);
    assert.equal(tool.buildRoutineSmartCardAttachment({ routine: {} as never, body: 'b' }).contentType, 'card');
  });

  it('http is nobody’s and api only the Public API channel’s', () => {
    const { forPlugin } = setup();
    assert.throws(() => forPlugin(TELEGRAM).captureRoutineTurn(turn('http')), refused);
    assert.throws(() => forPlugin(TELEGRAM).captureRoutineTurn(turn('api')), refused);
  });

  it('reads the stated turn once', () => {
    const { calls, forPlugin } = setup();
    let reads = 0;
    const flipping = Object.defineProperty({ userId: 'u', conversationRef: {} }, 'channel', {
      enumerable: true,
      get: () => (reads++ === 0 ? 'teams' : 'telegram'),
    }) as RoutineTurnInput;
    forPlugin(TEAMS).captureRoutineTurn(flipping);
    assert.equal((calls[0]![1] as RoutineTurnInput).channel, 'teams');
    assert.equal(reads, 1);
  });

  it('the browser chat’s channel (web) and the web room (http) are nobody’s', async () => {
    const { calls, forPlugin } = setup();
    for (const channel of ['web', 'Web ', 'http']) {
      assert.throws(() => forPlugin(TELEGRAM).publishProactiveSend(channel, async () => undefined), refused);
      assert.throws(() => forPlugin(TELEGRAM).beginRoutineTurn(turn(channel)), refused);
    }
    assert.equal(calls.length, 0);
  });

  it('reads a card action once: the check and the action see the same routine', async () => {
    const { calls, forPlugin } = setup();
    let reads = 0;
    const flipping = Object.defineProperty({ action: 'delete', actor: { tenant: 't', userId: 'u', extra: 1 } }, 'id', {
      enumerable: true,
      get: () => (reads++ === 0 ? 'r-teams' : 'r-telegram'),
    });
    await forPlugin(TEAMS).handleRoutineAction(flipping as never);
    const handed = calls[0]![1] as { id: string; actor: Record<string, unknown> };
    assert.equal(handed.id, 'r-teams');
    assert.deepEqual(handed.actor, { tenant: 't', userId: 'u' });
    assert.equal(reads, 1);
  });
});
