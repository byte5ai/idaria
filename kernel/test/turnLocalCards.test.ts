import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import {
  BookMeetingTool,
  ClarifyingQuestionTool,
  FindFreeSlotsTool,
  SuggestFollowUpsTool,
  turnContext,
} from '@idaria/orchestrator';

/**
 * TRN-73 — one tool instance serves every turn of an agent, so a choice card,
 * follow-up buttons, a slot-picker card, a consent flag and the caller's SSO
 * context must stay with the turn that set them.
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

type CalendarDeps = ConstructorParameters<typeof FindFreeSlotsTool>;

/** Fakes that record which SSO assertion a token was acquired for. */
function calendarDeps(assertions: string[]): CalendarDeps {
  let next = 0;
  const slots = new Map<string, { slotId: string; expiresAt: number; start: string; end: string; attendees: string[] }>();
  const obo = {
    acquireTokenForUser: async (assertion: string | undefined) => {
      assertions.push(assertion ?? '');
      return `token-for-${assertion ?? ''}`;
    },
  };
  const calendar = {
    getSelfAddress: async (token: string) => `${token.replace('token-for-', '')}@example.com`,
    findMeetingTimes: async () => [],
    getSchedule: async () => [{ user: 'host@example.com', availabilityView: '0000' }],
    createEvent: async () => ({
      id: 'evt',
      webLink: 'https://example.com/evt',
      subject: 'S',
      start: '2026-12-18T09:00:00Z',
      end: '2026-12-18T09:30:00Z',
    }),
  };
  const cache = {
    put: (entry: { start: string; end: string; attendees: string[] }) => {
      const slot = { ...entry, slotId: `slot-${String(next++)}`, expiresAt: Date.now() + 60_000 };
      slots.set(slot.slotId, slot);
      return slot;
    },
    get: (id: string) => slots.get(id),
    consume: (id: string) => {
      const slot = slots.get(id);
      slots.delete(id);
      return slot;
    },
  };
  return [obo, calendar, cache] as unknown as CalendarDeps;
}

const FIND_INPUT = { durationMinutes: 30, windowStart: '2026-12-18T09:00:00Z', windowDays: 1 };

describe('turn-local calendar state (TRN-73)', () => {
  it("a concurrent turn without an assertion never uses another turn's SSO context", async () => {
    const assertions: string[] = [];
    const tool = new FindFreeSlotsTool(...calendarDeps(assertions));
    await inTurn('turn-a', async () => tool.setTurnContext({ ssoAssertion: 'assertion-a' }));

    const outB = await inTurn('turn-b', () => tool.handle(FIND_INPUT));
    assert.equal((JSON.parse(outB) as { code: string }).code, 'sso_unavailable');
    assert.deepEqual(assertions, []);

    const outA = await inTurn('turn-a', () => tool.handle(FIND_INPUT));
    assert.equal((JSON.parse(outA) as { status: string }).status, 'slots_found');
    assert.deepEqual(assertions, ['assertion-a']);
  });

  it('each turn uses its own assertion, and clearing one turn leaves the other', async () => {
    const assertions: string[] = [];
    const tool = new FindFreeSlotsTool(...calendarDeps(assertions));
    await inTurn('turn-a', async () => tool.setTurnContext({ ssoAssertion: 'assertion-a' }));
    await inTurn('turn-b', async () => tool.setTurnContext({ ssoAssertion: 'assertion-b' }));
    await inTurn('turn-b', async () => tool.clearTurnContext());

    await inTurn('turn-a', () => tool.handle(FIND_INPUT));
    assert.deepEqual(assertions, ['assertion-a']);
  });

  it('a concurrent turn does not take the slot card or consent flag of another turn', async () => {
    const tool = new FindFreeSlotsTool(...calendarDeps([]));
    await inTurn('turn-a', async () => tool.setTurnContext({ ssoAssertion: 'assertion-a' }));
    await inTurn('turn-a', () => tool.handle(FIND_INPUT));
    await inTurn('turn-c', () => tool.handle(FIND_INPUT));

    const byB = await inTurn('turn-b', async () => ({
      card: tool.takePendingCard(),
      consent: tool.takeConsentRequired(),
    }));
    assert.equal(byB.card, undefined);
    assert.equal(byB.consent, false);

    assert.ok(await inTurn('turn-a', async () => tool.takePendingCard()));
    assert.equal(await inTurn('turn-a', async () => tool.takeConsentRequired()), false);
    assert.equal(await inTurn('turn-c', async () => tool.takeConsentRequired()), true);
    assert.equal(await inTurn('turn-c', async () => tool.takeConsentRequired()), false);
  });

  it("book_meeting keeps each turn's SSO context and consent flag apart", async () => {
    const assertions: string[] = [];
    const deps = calendarDeps(assertions);
    const finder = new FindFreeSlotsTool(...deps);
    const booker = new BookMeetingTool(...deps);
    await inTurn('turn-a', async () => {
      finder.setTurnContext({ ssoAssertion: 'assertion-a' });
      booker.setTurnContext({ ssoAssertion: 'assertion-a' });
    });
    const found = JSON.parse(await inTurn('turn-a', () => finder.handle(FIND_INPUT))) as {
      slots: Array<{ slotId: string }>;
    };
    const slotId = found.slots[0]?.slotId ?? '';

    const outB = await inTurn('turn-b', () => booker.handle({ slotId, subject: 'Sync' }));
    assert.equal((JSON.parse(outB) as { code: string }).code, 'sso_unavailable');
    assert.equal(await inTurn('turn-a', async () => booker.takeConsentRequired()), false);
    assert.equal(await inTurn('turn-b', async () => booker.takeConsentRequired()), true);

    const outA = await inTurn('turn-a', () => booker.handle({ slotId, subject: 'Sync' }));
    assert.equal((JSON.parse(outA) as { status: string }).status, 'booked');
    assert.deepEqual(assertions, ['assertion-a', 'assertion-a']);
  });
});
