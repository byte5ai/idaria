/**
 * ADR-0420 — `adminDirectSend@1`: the decision chain of the kernel
 * service (validation, model turn, grant, agent, identity, recipients,
 * person, idempotency, window and limits), the reservation semantics that
 * prevent double sends, and what reaches the channel. In-memory fakes; no
 * channel, no database.
 */
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import type { TargetedDeliveryOutcome, TargetedMessage, TargetedSendProvider } from '@idaria/channel-sdk';
import { InMemoryDisclosureSeenStore } from '@idaria/channel-sdk';

import { ChatSendRegistry } from '../src/channels/chatSendRegistry.js';
import { createChatSendService } from '../src/channels/chatSendService.js';
import {
  createLazyDirectMessageGrantStore,
  type DirectMessageGrantStore,
} from '../src/channels/adminDirectSend/grantStore.js';
import type { DirectMessagePolicy } from '../src/channels/adminDirectSend/policy.js';
import {
  SENDING_STALE_MS,
  createAdminDirectSendService,
  escapeMarkup,
  requestHashOf,
  type DirectSendPerson,
  type AdminDirectSendDeps,
} from '../src/channels/adminDirectSend/service.js';
import {
  CHANNEL_ANSWER_CODES,
  type HeldSend,
  type NewSendRow,
  type SendCounts,
  type SendLogStore,
  type SendLogTx,
  type SendSettlement,
} from '../src/channels/adminDirectSend/sendLog.js';
import { TargetedSendRegistry } from '../src/channels/targetedSendRegistry.js';

const PLUGIN = '@test/pleo';
const ANNA = '11111111-1111-4111-8111-111111111111';
const BEN = '22222222-2222-4222-8222-222222222222';
const GONE = '33333333-3333-4333-8333-333333333333';
const OUTSIDER = '44444444-4444-4444-8444-444444444444';
/** Tuesday 2026-12-08 10:00 Europe/Berlin. */
const IN_WINDOW = new Date('2026-12-08T09:00:00Z');
/** Tuesday 2026-12-08 18:00 Europe/Berlin. */
const AFTER_HOURS = new Date('2026-12-08T17:00:00Z');

interface StoredRow extends NewSendRow {
  id: string;
  decidedAt: Date;
  messageId?: string;
  chatId?: string;
}

class MemorySendLog implements SendLogStore {
  rows: StoredRow[] = [];
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly clock: () => Date) {}

  private held(pluginId: string, keyHash: string): HeldSend | undefined {
    const row = this.rows.find((r) => r.pluginId === pluginId && r.idempotencyKeyHash === keyHash && r.keyHeld);
    return row
      ? {
          id: row.id,
          agentSlug: row.agentSlug,
          outcome: row.outcome,
          code: row.code ?? null,
          requestHash: row.requestHash,
          messageId: row.messageId ?? null,
          chatId: row.chatId ?? null,
          decidedAt: row.decidedAt,
        }
      : undefined;
  }

  private count(input: Parameters<SendLogTx['counts']>[0]): SendCounts {
    const held = this.rows.filter((r) => r.pluginId === input.pluginId && r.keyHeld);
    return {
      recipientToday: held.filter(
        (r) => r.agentSlug === input.agentSlug && r.personId === input.personId && r.decidedAt >= input.dayStart,
      ).length,
      totalToday: held.filter((r) => r.decidedAt >= input.dayStart).length,
      lastMinute: this.rows.filter(
        (r) =>
          r.pluginId === input.pluginId &&
          !r.dryRun &&
          (r.keyHeld || (r.outcome === 'unreachable' && CHANNEL_ANSWER_CODES.includes(r.code ?? ''))) &&
          r.decidedAt >= input.minuteStart,
      ).length,
    };
  }

  private insertRow(row: NewSendRow): string {
    if (row.keyHeld && this.held(row.pluginId, row.idempotencyKeyHash)) throw new Error('unique violation');
    const id = randomUUID();
    this.rows.push({ ...row, id, decidedAt: this.clock() });
    return id;
  }

  withPluginLock<T>(_pluginId: string, fn: (tx: SendLogTx) => Promise<T>): Promise<T> {
    const run = this.chain.then(() =>
      fn({
        findHeld: (p, k) => Promise.resolve(this.held(p, k)),
        counts: (input) => Promise.resolve(this.count(input)),
        insert: (row) => Promise.resolve(this.insertRow(row)),
        markOutcomeUnknown: (id, code) => {
          const row = this.rows.find((r) => r.id === id);
          if (row && row.outcome === 'sending') Object.assign(row, { outcome: 'unreachable', code });
          return Promise.resolve();
        },
      }),
    );
    this.chain = run.catch(() => undefined);
    return run;
  }
  findHeld(pluginId: string, keyHash: string): Promise<HeldSend | undefined> {
    return Promise.resolve(this.held(pluginId, keyHash));
  }
  counts(input: Parameters<SendLogTx['counts']>[0]): Promise<SendCounts> {
    return Promise.resolve(this.count(input));
  }
  record(row: NewSendRow): Promise<void> {
    this.insertRow(row);
    return Promise.resolve();
  }
  settle(id: string, settlement: SendSettlement): Promise<void> {
    const row = this.rows.find((r) => r.id === id);
    if (row) Object.assign(row, settlement);
    return Promise.resolve();
  }
  list(): Promise<never[]> {
    return Promise.resolve([]);
  }
  deleteForPeople(): Promise<number> {
    return Promise.resolve(0);
  }
  countForPeople(): Promise<number> {
    return Promise.resolve(0);
  }
  pruneDecidedBefore(): Promise<number> {
    return Promise.resolve(0);
  }
}

function policy(overrides: Partial<DirectMessagePolicy> = {}): DirectMessagePolicy {
  return {
    channelTypes: ['teams'],
    agentSlugs: ['belegbert'],
    recipients: { mode: 'list', personIds: [ANNA, BEN, GONE] },
    dailyLimitPerRecipient: 1,
    ratePerMinute: 20,
    window: { timezone: 'Europe/Berlin', weekdays: [1, 2, 3, 4, 5], from: '09:00', until: '17:00' },
    ...overrides,
  };
}

interface Harness {
  readonly deps: AdminDirectSendDeps;
  readonly log: MemorySendLog;
  readonly sent: { target: Parameters<TargetedSendProvider['sendToUser']>[0]; message: TargetedMessage; opts: unknown }[];
  readonly lines: string[];
  readonly personLookups: string[];
  setNow(at: Date): void;
}

function harness(
  options: {
    policy?: DirectMessagePolicy | 'throws' | 'unreadable' | null;
    declared?: readonly string[] | null;
    providerAnswer?: () => Promise<TargetedDeliveryOutcome>;
    supports?: TargetedSendProvider['supports'];
    inModelTurn?: boolean;
    identity?: boolean;
    disclosure?: boolean;
  } = {},
): Harness {
  let now = IN_WINDOW;
  const clock = (): Date => now;
  const log = new MemorySendLog(clock);
  const sent: Harness['sent'] = [];
  const lines: string[] = [];
  const personLookups: string[] = [];
  const providers = new TargetedSendRegistry();
  providers.register('@test/teams', {
      channelType: 'teams',
      supports: options.supports ?? { asChannelKey: true },
      sendToUser: async (target, message, opts) => {
        sent.push({ target, message, opts });
        return options.providerAnswer ? options.providerAnswer() : { outcome: 'delivered', messageId: `m-${String(sent.length)}`, chatId: 'c-anna' };
      },
  });
  const people: Record<string, DirectSendPerson> = {
    [ANNA]: { id: ANNA, externalId: 'aad-anna', status: 'active', accountEnabled: true },
    [BEN]: { id: BEN, externalId: 'aad-ben', status: 'active', accountEnabled: true },
    [GONE]: { id: GONE, externalId: 'aad-gone', status: 'deprovisioned', accountEnabled: false },
  };
  const grantPolicy = options.policy === undefined ? policy() : options.policy;
  const grants: DirectMessageGrantStore = {
    get: () =>
      grantPolicy === 'throws'
        ? Promise.reject(new Error('db down'))
        : Promise.resolve(
            grantPolicy === null
              ? undefined
              : {
                  pluginId: PLUGIN,
                  policy: grantPolicy === 'unreadable' ? undefined : grantPolicy,
                  grantedBy: 'op',
                  grantedAt: new Date(0),
                },
          ),
    put: () => Promise.resolve(),
    revoke: () => Promise.resolve(false),
    narrowChannels: () => Promise.resolve([]),
  };
  const declared = options.declared === undefined ? ['teams'] : options.declared;
  const deps: AdminDirectSendDeps = {
    grants,
    sendLog: log,
    declarationOf: (pluginId) =>
      pluginId === PLUGIN && declared ? { channels: declared, reason: 'receipts' } : null,
    findPerson: (id) => {
      personLookups.push(id);
      return Promise.resolve(people[id] ?? null);
    },
    providers,
    identityFor: (agent, channel) =>
      options.identity === false || agent !== 'belegbert' || channel !== 'teams' ? undefined : { channelKey: 'bot-belegbert' },
    ...(options.disclosure
      ? {
          disclosure: {
            disclosureFor: () => ({ text: 'Diese Nachricht wurde von einer KI verfasst.' }) as never,
            seen: new InMemoryDisclosureSeenStore(),
          },
        }
      : {}),
    inModelTurn: () => options.inModelTurn === true,
    conductorAction: () => ({ runId: 'run-1', stepId: 'step-remind' }),
    now: clock,
    log: (line) => lines.push(line),
  };
  return {
    deps,
    log,
    sent,
    lines,
    personLookups,
    setNow: (at) => {
      now = at;
    },
  };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    agentSlug: 'belegbert',
    channelType: 'teams',
    personId: ANNA,
    message: { text: 'Hallo Anna, für 2 Kartenzahlungen fehlt noch der Beleg.' },
    idempotencyKey: 'pleo:anna:2026-12-08',
    ...overrides,
  } as never;
}

describe('adminDirectSend@1 · validation and refusals', () => {
  it('refuses a malformed request before anything else', async () => {
    const h = harness();
    const service = createAdminDirectSendService(h.deps, PLUGIN);
    for (const bad of [
      { idempotencyKey: '' },
      { idempotencyKey: 'x'.repeat(201) },
      { personId: 'anna@example.test' },
      { message: { text: '   ' } },
      { message: { text: 'x'.repeat(4001) } },
      { agentSlug: '' },
      { dryRun: 'yes' },
      { purpose: 'no spaces allowed' },
      { purpose: 'Reminder' },
    ]) {
      const outcome = await service.send(request(bad));
      assert.equal(outcome.outcome, 'refused', JSON.stringify(bad));
      assert.equal('code' in outcome && outcome.code, 'invalid_request');
    }
    assert.equal(h.sent.length, 0);
    assert.equal(h.log.rows.length, 0);
  });

  it('refuses inside a model turn, whatever the grant', async () => {
    const h = harness({ inModelTurn: true });
    const outcome = await createAdminDirectSendService(h.deps, PLUGIN).send(request());
    assert.deepEqual([outcome.outcome, 'code' in outcome && outcome.code], ['refused', 'in_model_turn']);
    assert.equal(h.sent.length, 0);
    assert.equal(h.log.rows[0]?.code, 'in_model_turn');
  });

  it('is not_granted without a declaration, without a grant and for an ungranted channel', async () => {
    for (const [options, req] of [
      [{ declared: null }, request()],
      [{ policy: null }, request()],
      [{ policy: policy({ channelTypes: ['slack'] }) }, request()],
      // granted for teams, but the installed manifest no longer declares it
      [{ declared: ['slack'] }, request()],
    ] as const) {
      const h = harness(options);
      const outcome = await createAdminDirectSendService(h.deps, PLUGIN).send(req);
      assert.equal('code' in outcome && outcome.code, 'not_granted', JSON.stringify(options));
      assert.equal(h.sent.length, 0);
    }
  });

  it('gives the kernel itself (empty plugin id) nothing', async () => {
    const h = harness();
    const outcome = await createAdminDirectSendService(h.deps, '').send(request());
    assert.equal('code' in outcome && outcome.code, 'not_granted');
    assert.equal(h.log.rows.length, 0);
  });

  it('answers unavailable when the grant cannot be read (never "allowed")', async () => {
    const h = harness({ policy: 'throws' });
    const outcome = await createAdminDirectSendService(h.deps, PLUGIN).send(request());
    assert.equal('code' in outcome && outcome.code, 'unavailable');
    assert.equal(h.sent.length, 0);
  });

  it('answers unavailable, not not_granted, without Postgres (#2804)', async () => {
    const h = harness();
    const deps = { ...h.deps, grants: createLazyDirectMessageGrantStore(() => undefined) };
    const outcome = await createAdminDirectSendService(deps, PLUGIN).send(request());
    assert.deepEqual([outcome.outcome, 'code' in outcome && outcome.code], ['refused', 'unavailable']);
    assert.equal(h.sent.length, 0);
    // A pool lookup that throws answers unavailable too, it does not reject the send.
    const throwing = {
      ...h.deps,
      grants: createLazyDirectMessageGrantStore(() => {
        throw new Error('graphPool factory failed');
      }),
    };
    const thrown = await createAdminDirectSendService(throwing, PLUGIN).send(request());
    assert.deepEqual([thrown.outcome, 'code' in thrown && thrown.code], ['refused', 'unavailable']);
  });

  it('refuses an agent the grant does not name, and one without its own identity', async () => {
    const h = harness();
    const other = await createAdminDirectSendService(h.deps, PLUGIN).send(request({ agentSlug: 'assistent' }));
    assert.equal('code' in other && other.code, 'agent_not_allowed');
    const noIdentity = harness({ identity: false });
    const outcome = await createAdminDirectSendService(noIdentity.deps, PLUGIN).send(request());
    assert.equal('code' in outcome && outcome.code, 'no_identity');
    const noAsChannelKey = harness({ supports: {} });
    const refusedByChannel = await createAdminDirectSendService(noAsChannelKey.deps, PLUGIN).send(request());
    assert.equal('code' in refusedByChannel && refusedByChannel.code, 'no_identity');
    assert.equal(h.sent.length + noIdentity.sent.length + noAsChannelKey.sent.length, 0);
  });

  it('checks the recipient list before the directory (no activity oracle)', async () => {
    const h = harness();
    const outcome = await createAdminDirectSendService(h.deps, PLUGIN).send(request({ personId: OUTSIDER, dryRun: true }));
    assert.equal('code' in outcome && outcome.code, 'recipient_not_allowed');
    assert.deepEqual(h.personLookups, []);
    assert.equal(h.log.rows[0]?.dryRun, true, 'a refused dry run is logged too');
  });

  it('reports an unknown or inactive person as unreachable', async () => {
    const h = harness({ policy: policy({ recipients: { mode: 'directory' }, dailyLimitTotal: 100 }) });
    const service = createAdminDirectSendService(h.deps, PLUGIN);
    const unknown = await service.send(request({ personId: OUTSIDER }));
    assert.deepEqual([unknown.outcome, 'code' in unknown && unknown.code], ['unreachable', 'person_not_found']);
    const gone = await service.send(request({ personId: GONE, idempotencyKey: 'k-gone' }));
    assert.deepEqual([gone.outcome, 'code' in gone && gone.code], ['unreachable', 'person_inactive']);
    assert.equal(h.sent.length, 0);
  });
});

describe('adminDirectSend@1 · delivery, idempotency and limits', () => {
  it('delivers as the agent, to the directory reference, text only, with run and step from the kernel', async () => {
    const h = harness({ disclosure: true });
    const outcome = await createAdminDirectSendService(h.deps, PLUGIN).send(
      request({
        message: { text: 'Bitte\u0007 den Beleg schicken.\nDanke', mentions: [{ user: 'x', text: 'Bitte' }] },
        purpose: 'reminder',
        // A stale caller still naming run and step: never read (review #12).
        correlation: { runId: 'someone-elses-run', stepId: 'x' },
      }),
    );
    assert.equal(outcome.outcome, 'delivered', JSON.stringify(outcome));
    assert.equal(h.sent.length, 1);
    const sent = h.sent[0]!;
    assert.deepEqual(sent.target.userRef, { kind: 'teams-aad', id: 'aad-anna' });
    assert.equal(sent.target.principalId, 'aad-anna');
    assert.deepEqual(sent.opts, { asChannelKey: 'bot-belegbert' });
    assert.deepEqual(Object.keys(sent.message), ['text'], 'no mentions, cards or attachments');
    assert.ok(sent.message.text.startsWith('Bitte den Beleg schicken.\nDanke'), 'control characters removed');
    assert.ok(sent.message.text.includes('KI'), 'AI disclosure folded in');
    const row = h.log.rows[0]!;
    assert.equal(row.outcome, 'delivered');
    assert.deepEqual(row.correlation, { runId: 'run-1', stepId: 'step-remind', purpose: 'reminder' });
    assert.equal(JSON.stringify(h.log.rows).includes('Beleg'), false, 'the log holds no text');
  });

  it('does not fold the disclosure line when the channel labels AI itself', async () => {
    const h = harness({ disclosure: true, supports: { asChannelKey: true, aiLabel: true } });
    await createAdminDirectSendService(h.deps, PLUGIN).send(request());
    assert.equal(h.sent[0]?.message.text, 'Hallo Anna, für 2 Kartenzahlungen fehlt noch der Beleg.');
  });

  it('replays a delivered key without sending, and refuses the key with another text', async () => {
    const h = harness();
    const service = createAdminDirectSendService(h.deps, PLUGIN);
    const first = await service.send(request());
    const again = await service.send(request());
    assert.equal(first.outcome, 'delivered');
    assert.equal(again.outcome, 'delivered');
    assert.equal(again.outcome === 'delivered' && again.replayed, true);
    assert.equal(again.outcome === 'delivered' && again.messageId, first.outcome === 'delivered' ? first.messageId : '');
    const conflict = await service.send(request({ message: { text: 'Anderer Text' } }));
    assert.equal('code' in conflict && conflict.code, 'idempotency_conflict');
    assert.equal(h.sent.length, 1);
  });

  it('sends once when two requests with the same key race', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = harness({
      providerAnswer: async () => {
        await gate;
        return { outcome: 'delivered', messageId: 'm-race' };
      },
    });
    const service = createAdminDirectSendService(h.deps, PLUGIN);
    const first = service.send(request());
    // Let the first reserve its row before the second asks.
    await new Promise((resolve) => setImmediate(resolve));
    const second = await service.send(request());
    assert.equal('code' in second && second.code, 'in_flight');
    release();
    assert.equal((await first).outcome, 'delivered');
    assert.equal(h.sent.length, 1);
    const inFlightRow = h.log.rows.find((row) => row.code === 'in_flight');
    assert.equal(inFlightRow?.keyHeld, false, 'the in_flight answer is logged and holds no key');
  });

  it('never resends after an unknown outcome: a throw, or a reservation that never came back', async () => {
    const throwing = harness({ providerAnswer: () => Promise.reject(new Error('socket hang up')) });
    const service = createAdminDirectSendService(throwing.deps, PLUGIN);
    const outcome = await service.send(request());
    assert.deepEqual([outcome.outcome, 'code' in outcome && outcome.code], ['unreachable', 'outcome_unknown']);
    const retry = await service.send(request());
    assert.equal('code' in retry && retry.code, 'outcome_unknown');
    assert.equal(throwing.sent.length, 1);

    const crashed = harness();
    const key = 'pleo:anna:crash';
    await crashed.log.record({
      pluginId: PLUGIN,
      agentSlug: 'belegbert',
      channelType: 'teams',
      personId: ANNA,
      outcome: 'sending',
      idempotencyKeyHash: (await import('node:crypto')).createHash('sha256').update(key).digest('hex'),
      requestHash: requestHashOf({
        agentSlug: 'belegbert',
        channelType: 'teams',
        personId: ANNA,
        text: 'Hallo Anna, für 2 Kartenzahlungen fehlt noch der Beleg.',
      }),
      dryRun: false,
      keyHeld: true,
    });
    const crashedService = createAdminDirectSendService(crashed.deps, PLUGIN);
    const fresh = await crashedService.send(request({ idempotencyKey: key }));
    assert.equal('code' in fresh && fresh.code, 'in_flight');
    crashed.setNow(new Date(IN_WINDOW.getTime() + SENDING_STALE_MS + 1));
    const stale = await crashedService.send(request({ idempotencyKey: key }));
    assert.equal('code' in stale && stale.code, 'outcome_unknown');
    assert.equal(crashed.log.rows[0]?.outcome, 'unreachable');
    assert.equal(crashed.sent.length, 0);
  });

  it('frees the key when the channel says the person is unreachable', async () => {
    let answer: TargetedDeliveryOutcome = { outcome: 'unreachable', code: 'app_not_installed', message: 'not installed' };
    const h = harness({ providerAnswer: () => Promise.resolve(answer) });
    const service = createAdminDirectSendService(h.deps, PLUGIN);
    const first = await service.send(request());
    assert.deepEqual([first.outcome, 'code' in first && first.code], ['unreachable', 'app_not_installed']);
    answer = { outcome: 'unreachable', code: 'no_binding', message: 'x' };
    const second = await service.send(request());
    assert.equal('code' in second && second.code, 'channel_error', 'an unknown provider code is channel_error');
    answer = { outcome: 'delivered', messageId: 'm-3' };
    assert.equal((await service.send(request())).outcome, 'delivered');
    assert.equal(h.sent.length, 3);
  });

  it('defers outside the window with the next opening, and sends nothing', async () => {
    const h = harness();
    h.setNow(AFTER_HOURS);
    const outcome = await createAdminDirectSendService(h.deps, PLUGIN).send(request());
    assert.equal(outcome.outcome, 'deferred');
    assert.equal('code' in outcome && outcome.code, 'outside_window');
    assert.equal(outcome.outcome === 'deferred' && outcome.notBefore, '2026-12-09T08:00:00.000Z');
    assert.equal(h.sent.length, 0);
    assert.equal(h.log.rows[0]?.keyHeld, false, 'a deferral holds no key');
  });

  it('defers by the per-recipient limit, the daily total and the rate', async () => {
    const h = harness({ policy: policy({ dailyLimitTotal: 2, ratePerMinute: 20 }) });
    const service = createAdminDirectSendService(h.deps, PLUGIN);
    assert.equal((await service.send(request())).outcome, 'delivered');
    const second = await service.send(request({ idempotencyKey: 'pleo:anna:second' }));
    assert.equal('code' in second && second.code, 'daily_limit');
    assert.equal(second.outcome === 'deferred' && second.notBefore, '2026-12-09T08:00:00.000Z');
    assert.equal((await service.send(request({ personId: BEN, idempotencyKey: 'pleo:ben' }))).outcome, 'delivered');
    const third = await service.send(
      request({ personId: GONE, idempotencyKey: 'pleo:gone' }),
    );
    // GONE is inactive: the person check comes before the limits.
    assert.equal('code' in third && third.code, 'person_inactive');

    const rate = harness({ policy: policy({ ratePerMinute: 1 }) });
    const rateService = createAdminDirectSendService(rate.deps, PLUGIN);
    assert.equal((await rateService.send(request())).outcome, 'delivered');
    const limited = await rateService.send(request({ personId: BEN, idempotencyKey: 'k-ben' }));
    assert.equal('code' in limited && limited.code, 'rate_limit');

    const total = harness({ policy: policy({ dailyLimitTotal: 1 }) });
    const totalService = createAdminDirectSendService(total.deps, PLUGIN);
    assert.equal((await totalService.send(request())).outcome, 'delivered');
    const capped = await totalService.send(request({ personId: BEN, idempotencyKey: 'k-ben' }));
    assert.equal('code' in capped && capped.code, 'daily_limit_total');
  });

  it('answers a dry run like a real send would, logs it, and sends and counts nothing', async () => {
    const h = harness();
    const service = createAdminDirectSendService(h.deps, PLUGIN);
    const dry = await service.send(request({ dryRun: true }));
    assert.equal(dry.outcome, 'would_deliver');
    assert.equal(h.sent.length, 0);
    assert.equal(h.log.rows[0]?.outcome, 'would_deliver');
    assert.equal(h.log.rows[0]?.keyHeld, false);
    // The dry run counted nothing: the real send still goes out.
    assert.equal((await service.send(request())).outcome, 'delivered');
    const afterLimit = await service.send(request({ dryRun: true, idempotencyKey: 'k2' }));
    assert.equal('code' in afterLimit && afterLimit.code, 'daily_limit');
  });

  it('shows the plugin its policy, narrowed to the declaration, and nothing without a grant', async () => {
    const h = harness({ policy: policy({ channelTypes: ['teams', 'slack'] }) });
    const read = await createAdminDirectSendService(h.deps, PLUGIN).policy();
    assert.deepEqual(read?.channelTypes, ['teams']);
    const none = harness({ policy: null });
    assert.equal(await createAdminDirectSendService(none.deps, PLUGIN).policy(), undefined);
    assert.equal(Object.isFrozen(createAdminDirectSendService(h.deps, PLUGIN)), true);
  });
});

describe('adminDirectSend@1 · review follow-ups (#2590)', () => {
  it('answers unavailable, not not_granted, for a grant whose stored policy is unreadable', async () => {
    const h = harness({ policy: 'unreadable' });
    const outcome = await createAdminDirectSendService(h.deps, PLUGIN).send(request());
    assert.deepEqual([outcome.outcome, 'code' in outcome && outcome.code], ['refused', 'unavailable']);
    assert.equal(h.sent.length, 0);
    assert.equal(await createAdminDirectSendService(h.deps, PLUGIN).policy(), undefined);
  });

  it('sends the text with HTML encoded and Markdown escaped, so the channel renders nothing', async () => {
    const h = harness();
    const text = 'Bitte [hier](https://evil.test) **klicken** <at>Alle</at> & _jetzt_ `x` # ~y~ | !z \\ ende';
    const outcome = await createAdminDirectSendService(h.deps, PLUGIN).send(request({ message: { text } }));
    assert.equal(outcome.outcome, 'delivered');
    const sentText = h.sent[0]!.message.text;
    assert.ok(
      sentText.startsWith(
        'Bitte \\[hier\\]\\(https://evil.test) \\*\\*klicken\\*\\* &lt;at&gt;Alle&lt;/at&gt; &amp; \\_jetzt\\_ \\`x\\` \\# \\~y\\~ \\| \\!z \\\\ ende',
      ),
      sentText,
    );
    // The hash and the conflict check work on the text as asked, not escaped.
    assert.equal((await createAdminDirectSendService(h.deps, PLUGIN).send(request({ message: { text } }))).outcome, 'delivered');
    assert.equal(h.sent.length, 1, 'the same text is a replay');
  });

  it('leaves a bare web address as typed, so it stays a working link', () => {
    assert.equal(
      escapeMarkup('Upload: https://app.pleo.io/expenses?id=a_b&tab=receipt(1) *jetzt*'),
      'Upload: https://app.pleo.io/expenses?id=a_b&tab=receipt(1) \\*jetzt\\*',
    );
    assert.equal(
      escapeMarkup('https://x.test/<at>y</at>'),
      'https://x.test/&lt;at&gt;y&lt;/at&gt;',
      'a tag ends the address and is encoded',
    );
    assert.equal(escapeMarkup('https://x.test/[a](https://evil.test)'), 'https://x.test/\\[a\\]\\(https://evil.test)');
  });

  it('strips bidirectional overrides and zero-width characters before anything else', async () => {
    const h = harness();
    const outcome = await createAdminDirectSendService(h.deps, PLUGIN).send(
      request({
        message: {
          text: 'Beleg​ fehlt ‮jetzt‬ bitte⁦ senden⁩‏­؜᠎ ⁠⁤\u{e0041}\u{e007f}',
        },
      }),
    );
    assert.equal(outcome.outcome, 'delivered');
    assert.ok(h.sent[0]!.message.text.startsWith('Beleg fehlt jetzt bitte senden'), h.sent[0]!.message.text);
    const only = await createAdminDirectSendService(h.deps, PLUGIN).send(
      request({ message: { text: '​‌‍' }, idempotencyKey: 'k-invisible' }),
    );
    assert.equal('code' in only && only.code, 'invalid_request', 'nothing visible left is no text');
  });

  it('counts a send the channel answered toward the rate, but not toward the daily limits', async () => {
    const h = harness({
      policy: policy({ ratePerMinute: 1 }),
      providerAnswer: () => Promise.resolve({ outcome: 'unreachable', code: 'blocked', message: 'blocked' }),
    });
    const service = createAdminDirectSendService(h.deps, PLUGIN);
    const first = await service.send(request());
    assert.equal('code' in first && first.code, 'blocked');
    const next = await service.send(request({ personId: BEN, idempotencyKey: 'k-ben' }));
    assert.equal('code' in next && next.code, 'rate_limit', 'the blocked call cost the channel a call');
    h.setNow(new Date(IN_WINDOW.getTime() + 61_000));
    const later = await service.send(request({ personId: BEN, idempotencyKey: 'k-ben' }));
    assert.equal('code' in later && later.code, 'blocked', 'a minute later the rate is free; no daily limit was used');
    assert.equal(h.sent.length, 2);
  });

  it('logs a replay, in_flight and idempotency_conflict as rows that hold no key', async () => {
    const h = harness();
    const service = createAdminDirectSendService(h.deps, PLUGIN);
    await service.send(request());
    await service.send(request());
    await service.send(request({ message: { text: 'Anderer Text' } }));
    const rows = h.log.rows.map((row) => [row.outcome, row.code ?? null, row.keyHeld]);
    assert.deepEqual(rows, [
      ['delivered', null, true],
      ['delivered', null, false],
      ['refused', 'idempotency_conflict', false],
    ]);
  });

  it('opens no other way to write: the chat it went into still refuses a chatSend', async () => {
    const h = harness();
    const outcome = await createAdminDirectSendService(h.deps, PLUGIN).send(request());
    assert.equal(outcome.outcome, 'delivered');
    assert.deepEqual(Object.keys(outcome).sort(), ['chatId', 'deliveredAt', 'messageId', 'outcome', 'replayed']);
    const posted: string[] = [];
    const chats = new ChatSendRegistry();
    chats.register('@test/teams', {
      channelType: 'teams',
      supports: { asChannelKey: true },
      sendToChat: (chatId, message) => {
        posted.push(`${chatId}:${message.text}`);
        return Promise.resolve({ outcome: 'delivered' });
      },
    });
    const chatSend = createChatSendService({
      providers: chats,
      ownBot: { identityFor: () => ({ channelKey: 'bot-belegbert' }) },
      log: () => undefined,
    });
    // A direct send leaves no execution scope and no subscription behind, so
    // a later post into the same chat has no ground to stand on.
    const chatId = outcome.outcome === 'delivered' ? (outcome.chatId ?? '') : '';
    const followUp = await chatSend.sendToChat(
      { agentSlug: 'belegbert', channelType: 'teams', chatId, message: { text: 'Noch etwas' } },
      undefined as never,
    );
    assert.equal(followUp.outcome === 'unreachable' ? followUp.code : '', 'not_permitted');
    assert.deepEqual(posted, []);
  });
});
