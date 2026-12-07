/**
 * ADR-0386 — the note of an operator who asked the kernel to install an
 * agent: taken once, for that agent and room only, and not after it aged out.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  OPERATOR_INSTALL_INTENT_TTL_MS,
  OperatorInstallIntents,
  operatorOfKernelInstall,
} from '../src/agentTeams/operatorInstallIntents.js';

describe('operator install intents', () => {
  it('is taken once, for the agent and room it was noted for', () => {
    const intents = new OperatorInstallIntents(() => 0);
    intents.note('lead', 'teams', 'Team-1', 'user:olga@example.org');
    assert.equal(intents.take('other', 'teams', ['team-1']), undefined);
    assert.equal(intents.take('lead', 'teams', ['team-2']), undefined);
    assert.equal(intents.take('lead', 'slack', ['team-1']), undefined);
    assert.equal(intents.take('lead', 'teams', ['conversation', 'team-1']), 'user:olga@example.org');
    assert.equal(intents.take('lead', 'teams', ['team-1']), undefined);
  });

  it('B9: is void once the install did not happen, and lives ten minutes at most', () => {
    const clock = { now: 0 };
    const intents = new OperatorInstallIntents(() => clock.now);
    intents.note('lead', 'teams', 'team-1', 'user:olga@example.org');
    intents.forget('lead', 'teams', 'TEAM-1');
    assert.equal(intents.take('lead', 'teams', ['team-1']), undefined);
    intents.note('lead', 'teams', 'team-1', 'user:olga@example.org');
    clock.now = OPERATOR_INSTALL_INTENT_TTL_MS + 1;
    assert.equal(intents.take('lead', 'teams', ['team-1']), undefined);
    assert.ok(OPERATOR_INSTALL_INTENT_TTL_MS <= 10 * 60_000);
  });

  it('#2516: a run that ends voids only its own note, not a newer one for the same room', () => {
    const intents = new OperatorInstallIntents(() => 0);
    const first = intents.note('lead', 'teams', 'team-1', 'user:olga@example.org');
    const second = intents.note('lead', 'teams', 'Team-1', 'user:piet@example.org');
    assert.notEqual(first, second);
    intents.forget('lead', 'teams', 'team-1', first);
    assert.equal(intents.take('lead', 'teams', ['team-1']), 'user:piet@example.org');
    // Its own id voids it; an uninstall (no id) voids whatever note the room has.
    const third = intents.note('lead', 'teams', 'team-1', 'user:olga@example.org');
    intents.forget('lead', 'teams', 'team-1', third);
    assert.equal(intents.take('lead', 'teams', ['team-1']), undefined);
    intents.note('lead', 'teams', 'team-1', 'user:olga@example.org');
    intents.forget('lead', 'teams', 'team-1');
    assert.equal(intents.take('lead', 'teams', ['team-1']), undefined);
  });

  it('forgets a note that aged out', () => {
    const clock = { now: 0 };
    const intents = new OperatorInstallIntents(() => clock.now, 1_000);
    intents.note('lead', 'teams', 'team-1', 'user:olga@example.org');
    clock.now = 1_001;
    assert.equal(intents.take('lead', 'teams', ['team-1']), undefined);
  });
});

describe('#2459 N3 — operatorOfKernelInstall', () => {
  const OLGA = 'user:olga@example.org';
  const evidence = (running: string | null, recorded: string[] | undefined) => ({
    runningRoom: () => running,
    recordedRooms: () => Promise.resolve(recorded),
  });

  it('counts the note while the kernel install into that room runs', async () => {
    const intents = new OperatorInstallIntents(() => 0);
    intents.note('lead', 'teams', 'team-1', OLGA);
    assert.equal(await operatorOfKernelInstall(intents, evidence('TEAM-1', []), 'lead', 'teams', ['team-1']), OLGA);
  });

  it('counts the note when the install into that room is recorded', async () => {
    const intents = new OperatorInstallIntents(() => 0);
    intents.note('lead', 'teams', 'team-1', OLGA);
    assert.equal(await operatorOfKernelInstall(intents, evidence(null, ['Team-1']), 'lead', 'teams', ['scope', 'team-1']), OLGA);
  });

  it('neither running nor recorded there: no operator, and the note is used up', async () => {
    const intents = new OperatorInstallIntents(() => 0);
    intents.note('lead', 'teams', 'team-1', OLGA);
    assert.equal(await operatorOfKernelInstall(intents, evidence('team-2', ['team-3']), 'lead', 'teams', ['team-1']), undefined);
    assert.equal(intents.take('lead', 'teams', ['team-1']), undefined);
  });

  it('no note: no operator, even with the install recorded', async () => {
    const intents = new OperatorInstallIntents(() => 0);
    assert.equal(await operatorOfKernelInstall(intents, evidence('team-1', ['team-1']), 'lead', 'teams', ['team-1']), undefined);
  });

  it('N4: a re-install that ended without installing voids the note; an older record does not revive it', async () => {
    const intents = new OperatorInstallIntents(() => 0);
    intents.note('lead', 'teams', 'team-1', OLGA);
    intents.forget('lead', 'teams', 'team-1');
    assert.equal(await operatorOfKernelInstall(intents, evidence(null, ['team-1']), 'lead', 'teams', ['team-1']), undefined);
  });

  it('without the install store the recorded check finds nothing', async () => {
    const intents = new OperatorInstallIntents(() => 0);
    intents.note('lead', 'teams', 'team-1', OLGA);
    assert.equal(await operatorOfKernelInstall(intents, evidence(undefined as never, undefined), 'lead', 'teams', ['team-1']), undefined);
  });
});
