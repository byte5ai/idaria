import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  ClarifyingQuestionTool,
  SuggestFollowUpsTool,
  turnContext,
} from '@idaria/orchestrator';

/**
 * TRN-73 — one tool instance serves every turn of an agent, so a choice card
 * or follow-up buttons must stay with the turn that scheduled them.
 */

function inTurn<T>(turnId: string, fn: () => Promise<T>): Promise<T> {
  return turnContext.run({ turnId, turnDate: '2026-12-17' }, fn);
}

const FOLLOW_UPS_A = {
  options: [
    { label: 'Top 10 für 2025', prompt: 'Die zehn deutschen Städte mit den höchsten Hotelpreisen 2025' },
    { label: 'Top 5 für 2024', prompt: 'Die fünf deutschen Städte mit den höchsten Hotelpreisen 2024' },
  ],
};

const CHOICE_A = {
  question: 'Welches Modul?',
  options: [{ label: 'Sales' }, { label: 'POS' }],
};

describe('turn-local cards (TRN-73)', () => {
  it('a concurrent turn does not take the follow-ups another turn scheduled', async () => {
    const tool = new SuggestFollowUpsTool();
    await inTurn('turn-a', () => tool.handle(FOLLOW_UPS_A));

    const takenByB = await inTurn('turn-b', async () => ({
      has: tool.hasPending(),
      taken: tool.takePending(),
    }));
    assert.equal(takenByB.has, false);
    assert.equal(takenByB.taken, undefined);

    const takenByA = await inTurn('turn-a', async () => tool.takePending());
    assert.deepEqual(
      takenByA?.map((o) => o.label),
      ['Top 10 für 2025', 'Top 5 für 2024'],
    );
    assert.equal(await inTurn('turn-a', async () => tool.takePending()), undefined);
  });

  it('two turns keep their own follow-ups side by side', async () => {
    const tool = new SuggestFollowUpsTool();
    await inTurn('turn-a', () => tool.handle(FOLLOW_UPS_A));
    await inTurn('turn-b', () =>
      tool.handle({
        options: [
          { label: 'Kürzer', prompt: 'Eine kürzere Abwesenheitsnotiz' },
          { label: 'Englisch', prompt: 'Die Abwesenheitsnotiz auf Englisch' },
        ],
      }),
    );
    const b = await inTurn('turn-b', async () => tool.takePending());
    const a = await inTurn('turn-a', async () => tool.takePending());
    assert.equal(b?.[0]?.label, 'Kürzer');
    assert.equal(a?.[0]?.label, 'Top 10 für 2025');
  });

  it('a concurrent turn does not take the choice card another turn scheduled', async () => {
    const tool = new ClarifyingQuestionTool();
    await inTurn('turn-a', () => tool.handle(CHOICE_A));

    const takenByB = await inTurn('turn-b', async () => ({
      has: tool.hasPending(),
      taken: tool.takePending(),
    }));
    assert.equal(takenByB.has, false);
    assert.equal(takenByB.taken, undefined);

    const takenByA = await inTurn('turn-a', async () => tool.takePending());
    assert.equal(takenByA?.question, 'Welches Modul?');
  });

  it("another turn's pending card does not refuse this turn's ask_user_choice", async () => {
    const tool = new ClarifyingQuestionTool();
    await inTurn('turn-a', () => tool.handle(CHOICE_A));

    const outB = await inTurn('turn-b', () =>
      tool.handle({ question: 'Welcher Zeitraum?', options: [{ label: '2024' }, { label: '2025' }] }),
    );
    assert.equal((JSON.parse(outB) as { status: string }).status, 'choice_card_scheduled');

    // The first-call-wins guard still holds inside one turn.
    const outA2 = await inTurn('turn-a', () =>
      tool.handle({ question: 'Zweite?', options: [{ label: 'X' }, { label: 'Y' }] }),
    );
    assert.equal((JSON.parse(outA2) as { status: string }).status, 'choice_card_already_scheduled');

    assert.equal((await inTurn('turn-b', async () => tool.takePending()))?.question, 'Welcher Zeitraum?');
    assert.equal((await inTurn('turn-a', async () => tool.takePending()))?.question, 'Welches Modul?');
  });

  it('drops the oldest undrained turn once 256 turns hold a card', async () => {
    const tool = new SuggestFollowUpsTool();
    for (let i = 0; i <= 256; i++) {
      await inTurn(`turn-${i}`, () => tool.handle(FOLLOW_UPS_A));
    }
    assert.equal(await inTurn('turn-0', async () => tool.takePending()), undefined);
    assert.ok(await inTurn('turn-256', async () => tool.takePending()));
    assert.ok(await inTurn('turn-1', async () => tool.takePending()));
  });
});
