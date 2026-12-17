/**
 * ADR-0350 — a turn without the speaker's zone reads its clock in the
 * instance zone the kernel sets at boot (`PROACTIVE_TIMEZONE`), the same zone
 * its triggers and routines fall back to. Before the host sets one, the
 * built-in `TURN_TIME_ZONE` applies.
 *
 * Agent runtime code is imported from SOURCE, not the built barrel.
 */
import { afterEach, describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  TURN_TIME_ZONE,
  buildDateHeader,
  instanceTimeZone,
  resolveTurnTimeZone,
  setInstanceTimeZone,
  today,
  turnClock,
  turnContext,
} from '../../packages/harness-agent-runtime/src/turnContext.js';
import {
  TURN_TIME_ZONE as BUILT_TURN_TIME_ZONE,
  setInstanceTimeZone as setBuiltInstanceTimeZone,
  turnClock as builtTurnClock,
} from '@idaria/orchestrator';
import { readFileSync } from 'node:fs';

import { ManageRoutineTool } from '../../src/plugins/routines/manageRoutineTool.js';
import type { RoutineRunner } from '../../src/plugins/routines/routineRunner.js';
import type { CreateRoutineInput, Routine } from '../../src/plugins/routines/routineStore.js';
import { applyInstanceTimeZone } from '../../src/scheduler/instanceTimeZone.js';

describe('instance zone of a turn without the speaker zone', () => {
  afterEach(() => {
    setInstanceTimeZone(TURN_TIME_ZONE);
  });

  it('is the built-in zone until the host sets one', () => {
    assert.equal(instanceTimeZone(), TURN_TIME_ZONE);
    assert.equal(resolveTurnTimeZone(undefined), TURN_TIME_ZONE);
  });

  it('a set zone is the fallback of the clock, the date and the header', () => {
    assert.equal(setInstanceTimeZone('America/New_York'), true);
    const at = new Date('2026-12-13T19:42:00Z');
    assert.equal(resolveTurnTimeZone(undefined), 'America/New_York');
    assert.equal(resolveTurnTimeZone('Mars/Olympus_Mons'), 'America/New_York');
    assert.deepEqual(turnClock(at), {
      turnDate: '2026-12-13',
      turnStartedAt: '2026-12-13T19:42:00.000Z',
      turnTimeZone: 'America/New_York',
    });
    assert.equal(today(new Date('2026-12-14T03:00:00Z')), '2026-12-13');
    assert.match(buildDateHeader('2026-12-13', at), /14:42 \(America\/New_York, GMT-05:00\)/);
    assert.equal(turnContext.currentTurnTimeZone(), 'America/New_York');
  });

  it('the speaker zone still wins over the instance zone', () => {
    setInstanceTimeZone('America/New_York');
    assert.equal(turnClock(new Date(), 'Asia/Tokyo').turnTimeZone, 'Asia/Tokyo');
  });

  it('an invalid zone is refused and the current one stays', () => {
    setInstanceTimeZone('Asia/Tokyo');
    assert.equal(setInstanceTimeZone('Mars/Olympus_Mons'), false);
    assert.equal(setInstanceTimeZone(''), false);
    assert.equal(instanceTimeZone(), 'Asia/Tokyo');
  });
});

/** Creates one routine from a turn that reported no zone; returns the stored zone. */
async function routineZoneOf(proactiveTimeZone: string): Promise<string | undefined> {
  let stored: string | undefined;
  const runner = {
    async createRoutine(input: CreateRoutineInput): Promise<Routine> {
      stored = input.timezone ?? undefined;
      const at = new Date('2026-12-13T10:00:00Z');
      return {
        id: 'routine-1',
        tenant: 't',
        userId: 'u',
        name: input.name,
        cron: input.cron,
        prompt: input.prompt,
        channel: 'teams',
        chatRef: {},
        status: 'active',
        timeoutMs: 600_000,
        timezone: input.timezone ?? null,
        createdAt: at,
        updatedAt: at,
        lastRunAt: null,
        lastRunStatus: null,
        lastRunError: null,
      } as Routine;
    },
  } as unknown as RoutineRunner;
  const tool = new ManageRoutineTool({
    runner,
    resolveContext: () => ({ tenant: 't', userId: 'u', channel: 'teams', chatRef: {} }),
    defaultTimeZone: proactiveTimeZone,
  });
  await tool.handle({ action: 'create', name: 'morning', cron: '0 9 * * 1-5', prompt: 'summary' });
  return stored;
}

describe('boot sets the instance zone from PROACTIVE_TIMEZONE', () => {
  afterEach(() => {
    setBuiltInstanceTimeZone(BUILT_TURN_TIME_ZONE);
  });

  it('a turn without a zone and the routine it creates read one clock', async () => {
    const warnings: string[] = [];
    assert.equal(applyInstanceTimeZone('America/New_York', (m) => warnings.push(m)), 'America/New_York');
    assert.deepEqual(warnings, []);
    assert.equal(builtTurnClock().turnTimeZone, 'America/New_York');
    assert.equal(await routineZoneOf('America/New_York'), 'America/New_York');
  });

  it('an invalid PROACTIVE_TIMEZONE means UTC for both, with a warning', async () => {
    const warnings: string[] = [];
    assert.equal(applyInstanceTimeZone('Mars/Olympus_Mons', (m) => warnings.push(m)), 'UTC');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /not a valid IANA zone/);
    assert.equal(builtTurnClock().turnTimeZone, 'UTC');
    assert.equal(await routineZoneOf('Mars/Olympus_Mons'), 'UTC');
  });

  it('the kernel applies it at boot', () => {
    const source = readFileSync(new URL('../../src/index.ts', import.meta.url), 'utf8');
    assert.match(source, /applyInstanceTimeZone\(config\.PROACTIVE_TIMEZONE\)/);
  });
});
