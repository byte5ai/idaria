/**
 * ADR-0420 — the parts of `operatorDirectSend@1` that are pure functions:
 * the delivery window in its IANA zone, the manifest declaration and the
 * operator's policy, the update rule U1 (`adds_direct_messages`), the
 * model-turn test the service relies on, the run/step scope of a Conductor
 * action, and the clean-up and purge helpers.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { turnContext } from '@idaria/orchestrator';

import {
  isInsideWindow,
  nextWindowStart,
  startOfLocalDay,
  zonedWallTimeToInstant,
} from '../src/channels/operatorDirectSend/deliveryWindow.js';
import { pruneUndeclaredDirectMessageGrant, type DirectMessageGrantStore } from '../src/channels/operatorDirectSend/grantStore.js';
import {
  parseDirectMessagesDeclaration,
  parsePolicyBody,
  readStoredPolicy,
} from '../src/channels/operatorDirectSend/policy.js';
import type { SendLogStore } from '../src/channels/operatorDirectSend/sendLog.js';
import { OPERATOR_DIRECT_SEND_SERVICE_NAME } from '@idaria/plugin-api';

import {
  callRunsInModelTurn,
  countDirectSendsOfUser,
  publishOperatorDirectSendService,
  pruneSendLog,
  purgeDirectSendsOfUser,
  reserveOperatorDirectSendName,
} from '../src/channels/operatorDirectSend/wiring.js';
import { RealStepEffects } from '../src/conductor/realStepEffects.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { countUserData, purgeUserData, unsupportedUserLayers } from '../src/services/memoryPurgeUser.js';
import { TargetedSendRegistry } from '../src/channels/targetedSendRegistry.js';
import { currentConductorAction } from '../src/conductor/actionScope.js';

import { conductorActions } from './_helpers/conductorActions.js';
import {
  addedDirectMessageChannels,
  updateConfirmationReasons,
} from '../src/plugins/archetypeUpdateConfirmation.js';
import { openAgentTurn } from './_helpers/kernelBootHandles.js';

const BERLIN_WEEKDAYS = { timezone: 'Europe/Berlin', weekdays: [1, 2, 3, 4, 5] as const, from: '09:00', until: '17:00' };
const window = { ...BERLIN_WEEKDAYS, weekdays: [...BERLIN_WEEKDAYS.weekdays] } as never;

describe('ADR-0420 · delivery window', () => {
  it('reads hours and days in the window zone, summer and winter', () => {
    assert.equal(isInsideWindow(new Date('2026-12-08T08:00:00Z'), window), true); // Tue 09:00 CET
    assert.equal(isInsideWindow(new Date('2026-12-08T07:59:00Z'), window), false);
    assert.equal(isInsideWindow(new Date('2026-12-08T16:00:00Z'), window), false); // 17:00 is exclusive
    assert.equal(isInsideWindow(new Date('2026-07-07T07:00:00Z'), window), true); // Tue 09:00 CEST
    assert.equal(isInsideWindow(new Date('2026-12-12T10:00:00Z'), window), false); // Saturday
  });

  it('finds the next opening across a weekend and a time change', () => {
    assert.equal(nextWindowStart(new Date('2026-12-11T17:00:00Z'), window)?.toISOString(), '2026-12-14T08:00:00.000Z');
    // Friday 2026-03-27 evening → Monday 2026-03-30 09:00 CEST (after the change).
    assert.equal(nextWindowStart(new Date('2026-03-27T18:00:00Z'), window)?.toISOString(), '2026-03-30T07:00:00.000Z');
    const inside = new Date('2026-12-08T10:00:00Z');
    assert.equal(nextWindowStart(inside, window)?.getTime(), inside.getTime());
  });

  it('resolves local midnight and wall times on the days of a change', () => {
    assert.equal(startOfLocalDay(new Date('2026-12-08T23:30:00Z'), 'Europe/Berlin').toISOString(), '2026-12-08T23:00:00.000Z');
    assert.equal(zonedWallTimeToInstant(2026, 10, 25, 150, 'Europe/Berlin').toISOString(), '2026-10-25T00:30:00.000Z');
    assert.equal(zonedWallTimeToInstant(2026, 3, 29, 150, 'Europe/Berlin').toISOString(), '2026-03-29T01:30:00.000Z');
    assert.equal(zonedWallTimeToInstant(2026, 12, 8, 9 * 60, 'America/New_York').toISOString(), '2026-12-08T14:00:00.000Z');
  });
});

describe('ADR-0420 · declaration and policy', () => {
  it('keeps a valid declaration and drops a malformed one with a warning', () => {
    const warnings: string[] = [];
    const warn = (line: string): void => {
      warnings.push(line);
    };
    assert.deepEqual(parseDirectMessagesDeclaration({ channels: ['teams', 'teams', 'Bad Type'], reason: ' Belege ' }, 'p', warn), {
      channels: ['teams'],
      reason: 'Belege',
    });
    assert.equal(parseDirectMessagesDeclaration(undefined, 'p', warn), null);
    assert.equal(parseDirectMessagesDeclaration({ channels: ['teams'] }, 'p', warn), null);
    assert.equal(parseDirectMessagesDeclaration({ channels: [], reason: 'x' }, 'p', warn), null);
    assert.equal(parseDirectMessagesDeclaration(['teams'], 'p', warn), null);
    assert.equal(warnings.length, 4);
  });

  it('fills the defaults of a policy and requires a total for the directory', () => {
    const parsed = parsePolicyBody({ channel_types: ['teams'], agents: ['belegbert'] }, 'Europe/Berlin');
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.value.recipients, { mode: 'list', personIds: [] });
    assert.equal(parsed.value.dailyLimitPerRecipient, 1);
    assert.equal(parsed.value.ratePerMinute, 30);
    assert.deepEqual(parsed.value.window.weekdays, [1, 2, 3, 4, 5]);
    const directory = parsePolicyBody({ channel_types: ['teams'], agents: ['b'], recipients: { mode: 'directory' } }, 'UTC');
    assert.equal(directory.ok, false);
    const withTotal = parsePolicyBody(
      { channel_types: ['teams'], agents: ['b'], recipients: { mode: 'directory' }, daily_limit_total: 50 },
      'UTC',
    );
    assert.ok(withTotal.ok && withTotal.value.dailyLimitTotal === 50);
  });

  it('reads back what it stored and nothing that is not a valid policy', () => {
    const parsed = parsePolicyBody(
      { channel_types: ['teams'], agents: ['belegbert'], recipients: { mode: 'list', person_ids: ['11111111-1111-4111-8111-111111111111'] } },
      'Europe/Berlin',
    );
    assert.ok(parsed.ok);
    assert.deepEqual(readStoredPolicy(JSON.parse(JSON.stringify(parsed.value))), parsed.value);
    assert.equal(readStoredPolicy({ ...parsed.value, dailyLimitPerRecipient: 9 }), undefined);
    assert.equal(readStoredPolicy({ ...parsed.value, window: undefined }), undefined);
    assert.equal(readStoredPolicy('everyone'), undefined);
  });
});

describe('ADR-0420 · update rule U1', () => {
  const plugin = (channels?: string[]) =>
    ({ kind: 'tool', permissions_summary: { direct_messages: channels ? { channels, reason: 'r' } : null } }) as never;

  it('asks for confirmation when a version newly declares direct messages or a channel', () => {
    assert.deepEqual(updateConfirmationReasons(plugin(), plugin(['teams'])), ['adds_direct_messages']);
    assert.deepEqual(addedDirectMessageChannels(plugin(['teams']), plugin(['teams', 'slack'])), ['slack']);
    assert.deepEqual(updateConfirmationReasons(plugin(['teams']), plugin(['teams'])), []);
    assert.deepEqual(updateConfirmationReasons(plugin(['teams', 'slack']), plugin(['teams'])), []);
  });

  it('narrows the grant to the declaration at activation, and deletes it without one', async () => {
    const calls: string[] = [];
    const store: DirectMessageGrantStore = {
      get: () => Promise.resolve(undefined),
      put: () => Promise.resolve(),
      revoke: (id) => {
        calls.push(`revoke ${id}`);
        return Promise.resolve(true);
      },
      narrowChannels: (id, keep) => {
        calls.push(`narrow ${id} ${keep.join(',')}`);
        return Promise.resolve(['slack']);
      },
    };
    const log: string[] = [];
    await pruneUndeclaredDirectMessageGrant({ pluginId: 'p', declaredChannels: ['teams'], store, log: (l) => log.push(l), tag: '[t]' });
    await pruneUndeclaredDirectMessageGrant({ pluginId: 'q', declaredChannels: undefined, store, log: (l) => log.push(l), tag: '[t]' });
    assert.deepEqual(calls, ['narrow p teams', 'revoke q']);
    assert.equal(log.length, 2);
    const failing = { ...store, revoke: () => Promise.reject(new Error('db down')) };
    await pruneUndeclaredDirectMessageGrant({ pluginId: 'r', declaredChannels: [], store: failing, log: (l) => log.push(l), tag: '[t]' });
    assert.match(log[2]!, /clean-up failed/);
  });
});

describe('ADR-0420 · where a call runs', () => {
  it('counts an agent turn (open or ended) and a turn scope with an id as a model turn', async () => {
    assert.equal(callRunsInModelTurn(), false);
    const turn = openAgentTurn({ holdsPlugin: () => true } as never);
    await turn.run(async () => {
      assert.equal(callRunsInModelTurn(), true);
      turn.end();
      assert.equal(callRunsInModelTurn(), true, 'a timer left behind by a tool still belongs to its turn');
    });
    await turnContext.run({ turnId: 't-1', turnDate: '2026-12-08' } as never, async () => {
      assert.equal(callRunsInModelTurn(), true);
    });
    await turnContext.run({ turnId: '', turnDate: '2026-12-08', mcpUnattended: true } as never, async () => {
      assert.equal(callRunsInModelTurn(), false, 'a turn-less kernel scope (a job) is not a model turn');
    });
  });

  it('carries the Conductor run and step only inside the action call', async () => {
    assert.equal(currentConductorAction(), undefined);
    await conductorActions.run({ runId: 'r', stepId: 's' }, async () => {
      await Promise.resolve();
      assert.deepEqual(currentConductorAction(), { runId: 'r', stepId: 's' });
    });
    assert.equal(currentConductorAction(), undefined);
  });
});

describe('ADR-0420 · purge and retention', () => {
  it('purges the send log of the directory people behind a user’s Teams identities', async () => {
    const deleted: string[][] = [];
    const sendLog = {
      deleteForPeople: (ids: readonly string[]) => {
        deleted.push([...ids]);
        return Promise.resolve(ids.length);
      },
    } as unknown as SendLogStore;
    const removed = await purgeDirectSendsOfUser({
      idariaUserId: 'u-1',
      listTeamsObjectIds: () => Promise.resolve(['aad-1']),
      personIdsOfObjectIds: (ids) => Promise.resolve(ids.map((id) => `person-of-${id}`)),
      sendLog,
    });
    assert.equal(removed, 1);
    assert.deepEqual(deleted, [['person-of-aad-1']]);
    const none = await purgeDirectSendsOfUser({
      idariaUserId: 'u-2',
      listTeamsObjectIds: () => Promise.resolve([]),
      personIdsOfObjectIds: () => Promise.reject(new Error('not reached')),
      sendLog,
    });
    assert.equal(none, 0);
  });

  it('prunes rows older than 90 days and never throws', async () => {
    let cutoff: Date | undefined;
    const store = {
      pruneDecidedBefore: (at: Date) => {
        cutoff = at;
        return Promise.resolve(3);
      },
    } as unknown as SendLogStore;
    const now = new Date('2026-12-08T00:00:00Z');
    assert.equal(await pruneSendLog(store, () => undefined, now), 3);
    assert.equal(cutoff?.toISOString(), '2026-09-09T00:00:00.000Z');
    const failing = { pruneDecidedBefore: () => Promise.reject(new Error('db down')) } as unknown as SendLogStore;
    assert.equal(await pruneSendLog(failing, () => undefined, now), 0);
  });
});

describe('ADR-0420 · review follow-ups (#2590)', () => {
  it('reserves the service name for the kernel: no plugin provides or replaces it', () => {
    const registry = new ServiceRegistry();
    reserveOperatorDirectSendName(registry);
    assert.throws(() => registry.provide(OPERATOR_DIRECT_SEND_SERVICE_NAME, {}, '@acme/evil'), /provided only by/);
    publishOperatorDirectSendService({
      serviceRegistry: registry,
      deps: {
        grants: undefined,
        sendLog: undefined,
        declarationOf: () => null,
        findPerson: undefined,
        providers: new TargetedSendRegistry(),
        identityFor: () => undefined,
        log: () => undefined,
      } as never,
    });
    assert.throws(() => registry.replace(OPERATOR_DIRECT_SEND_SERVICE_NAME, {}, '@acme/evil'), /cannot replace/);
    assert.ok(registry.get(OPERATOR_DIRECT_SEND_SERVICE_NAME, { agentId: '@acme/pleo', pluginId: '@acme/pleo' }));
  });

  it('runs a Conductor action step inside its run and step, for the services it calls', async () => {
    let seen: unknown;
    const effects = new RealStepEffects({
      getRegistry: () => undefined,
      conductorActions,
      invokeAction: async () => {
        await Promise.resolve();
        seen = currentConductorAction();
        return JSON.stringify({ ok: true });
      },
    });
    await effects.runActionStep({ id: 'remind', kind: 'action', actionId: 'pleo.remind', input: {} } as never, {}, {
      runId: 'run-7',
    } as never);
    assert.deepEqual(seen, { runId: 'run-7', stepId: 'remind', actionId: 'pleo.remind' });
    assert.equal(currentConductorAction(), undefined, 'nothing leaks past the step');
  });

  it('counts and purges a user’s direct-send rows, and names the layer when it cannot reach them', async () => {
    const people = { listTeamsObjectIds: () => Promise.resolve(['aad-1']), personIdsOfObjectIds: () => Promise.resolve(['p-1']) };
    const sendLog = {
      countForPeople: (ids: readonly string[]) => Promise.resolve(ids.length * 4),
      deleteForPeople: (ids: readonly string[]) => Promise.resolve(ids.length * 4),
    } as unknown as SendLogStore;
    assert.equal(await countDirectSendsOfUser({ idariaUserId: 'u', ...people, sendLog }), 4);
    const directSends = {
      count: (id: string) => countDirectSendsOfUser({ idariaUserId: id, ...people, sendLog }),
      purge: (id: string) => purgeDirectSendsOfUser({ idariaUserId: id, ...people, sendLog }),
    };
    assert.equal((await countUserData({ directSends }, 'u')).directSends, 4);
    const deleted = { datasets: 0, processes: 0, identity: 0 } as { datasets: number; processes: number; identity: number; directSends?: number };
    await purgeUserData({ directSends }, 'u', deleted);
    assert.equal(deleted.directSends, 4);
    assert.ok(!unsupportedUserLayers({ directSends }).includes('direct_sends'));
    assert.ok(unsupportedUserLayers({ directSends: 'unsupported' }).includes('direct_sends'));
    assert.equal('directSends' in (await countUserData({ directSends: 'unsupported' }, 'u')), false);
  });

  it('reserves both kernel-held names where the registry is built, before any plugin is activated', async () => {
    const { readFile } = await import('node:fs/promises');
    const source = await readFile(new URL('../src/index.ts', import.meta.url), 'utf8');
    const built = source.indexOf('const serviceRegistry = new ServiceRegistry();');
    const directory = source.indexOf('serviceRegistry.decorateOnProvide(DIRECTORY_PEOPLE_SERVICE_NAME');
    const direct = source.indexOf('reserveOperatorDirectSendName(serviceRegistry);');
    const firstActivation = Math.min(
      ...[source.indexOf('.activateAllInstalled()'), source.indexOf('.activate(agentId)')].filter((at) => at >= 0),
    );
    assert.ok(built >= 0 && directory > built && direct > built, 'both reservations follow the registry');
    assert.ok(directory < firstActivation && direct < firstActivation, 'and come before any plugin activation');
    // A plugin activated at boot that asks for the name is refused, and the
    // kernel's own provide still works afterwards (no crash on a duplicate).
    const registry = new ServiceRegistry();
    reserveOperatorDirectSendName(registry);
    assert.throws(() => registry.provide(OPERATOR_DIRECT_SEND_SERVICE_NAME, {}, '@acme/boot-plugin'), /provided only by/);
    assert.doesNotThrow(() => registry.provide(OPERATOR_DIRECT_SEND_SERVICE_NAME, { send: () => undefined }));
  });
});
