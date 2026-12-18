/**
 * A lead asks a member of its team in a chat where the member has no identity
 * of its own (one bot per channel, a one-to-one chat, its bot not in the
 * room). The member runs with its own rights, nothing is posted in its name,
 * and the lead passes on what its model could read. Outside a team the rule
 * of ADR-0018 holds: no identity of its own, no consultation.
 *
 * What the lead's model then writes is a model's answer and is checked live;
 * these tests hold what the broker decides and what the lead, the member and
 * the identity judge are told.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { ChatTurnInput, SemanticAnswer } from '@idaria/channel-sdk';
import type { AgentSpeaker, SystemNotice } from '@idaria/plugin-api';
import {
  currentConsultation,
  readersOf,
  turnContext,
  unionLabels,
  type ConsultRequest,
  type DiscretionLabel,
} from '@idaria/orchestrator';

import {
  carriedContributionOf,
  contributionModelText,
  silenceRecheck,
  splitContributionModelText,
  unreadCarriedText,
} from '../../packages/harness-agent-runtime/src/consultation/consultTool.js';
import { deliveredContributionOf } from '../../packages/harness-agent-runtime/src/consultation/receivedContributions.js';
import { IdentityGuard } from '../../packages/harness-agent-runtime/src/identityGuard/guard.js';
import { withColleaguesNote } from '../../packages/harness-agent-runtime/src/identityGuard/guardedChatAgent.js';
import { createLlmIdentityJudge } from '../../packages/harness-agent-runtime/src/identityGuard/llmJudge.js';
import { createConsultationBroker, type ConsultRegistryEntry } from '../../src/consultation/consultationBroker.js';
import type { ContributionDelivery, NotConnectedCause } from '../../src/consultation/contributionDelivery.js';
import { ownBotDelivery } from '../_helpers/contributionDelivery.js';
import { runAsConsultation, runAsRoutedSender } from '../_helpers/kernelBootHandles.js';

const LEDGER = '@idaria/agent-odoo-accounting';
const CHAT = 'discord:server-channel';
const readers = readersOf(['u-board']);
const chatLabel: DiscretionLabel = { kind: 'context', key: CHAT, readers };
const BOARD = { channelType: 'discord', principal: 'user:board@example.com' } as const;
const PERSONAL = { channelType: 'discord', scope: { kind: 'personal', userId: 'd-board' } } as ConsultRequest['origin'];
const ANSWER = '68 invoices are open.';

/** A chat in which the colleague cannot post as itself, for `cause`. */
function withoutIdentity(cause: NotConnectedCause): ContributionDelivery {
  return {
    connect: async () => ({ connected: false, cause }),
    startTyping: () => assert.fail('nobody types for a member without an identity'),
    post: async () => assert.fail('nothing is posted for a member without an identity'),
  };
}

function setup(opts: {
  delivery?: ContributionDelivery;
  leadReads?: boolean;
  shielded?: boolean;
  surrogateFree?: boolean;
  /** Management leads accounting unless a test takes the edge away. */
  inTeam?: boolean;
  fail?: boolean;
  /** What the member answers. */
  answer?: string;
} = {}) {
  const told: string[] = [];
  const ledger: Array<{ status: string; outcome: string }> = [];
  const agent = (id: string, slug: string, plugins: string[]): ConsultRegistryEntry => ({
    agent: { id, slug, name: slug, identityLanguage: 'en' },
    plugins: plugins.map((pluginId) => ({ pluginId, enabled: true })),
    built: {
      bundle: {
        agent: {
          async chat(input: ChatTurnInput): Promise<SemanticAnswer> {
            const scope = currentConsultation();
            assert.ok(scope, 'the member runs inside a consultation scope');
            told.push(input.userMessage);
            if (opts.fail) throw new Error('model down');
            scope.result.labels = unionLabels([chatLabel, { kind: 'source', system: LEDGER, restricted: true }]);
            scope.result.wireAnswer = opts.answer ?? ANSWER;
            scope.result.wireSurrogateFree = opts.surrogateFree ?? true;
            scope.result.shielded = opts.shielded ?? true;
            return { text: opts.answer ?? ANSWER } as SemanticAnswer;
          },
        },
      },
    },
  });
  const entries = new Map([
    ['management', agent('m', 'management', [])],
    ['accounting', agent('b', 'accounting', [LEDGER])],
  ]);
  const inTeam = opts.inTeam ?? true;
  const broker = createConsultationBroker({
    consultationRuns: runAsConsultation,
    getDelivery: () => opts.delivery ?? withoutIdentity('no_own_bot'),
    store: {
      // Outside a team an ordinary grant with both switches on.
      getSwitches: async () => ({ consultable: !inTeam, mayConsult: !inTeam }),
      getGrant: async () =>
        inTeam
          ? undefined
          : { channelScope: null, allowedCapabilities: [], memoryAccess: 'none', disclosure: {}, maxCallsPerTurn: 2, maxCallsPerDay: 50 },
      startCall: async () => true,
      finishCall: async (_id: string, result: { status: string; outcome: string }) => {
        ledger.push({ status: result.status, outcome: result.outcome });
      },
      listActivePairs: async () => [],
    } as never,
    getRegistry: () => ({ get: (slug: string) => entries.get(slug), instanceDefaultSlug: () => undefined }) as never,
    isAvailableTo: (_agentId, sender) => sender.principal === BOARD.principal,
    leadsMember: async () => inTeam,
    listLeadPairs: async () => (inTeam ? [{ lead: 'management', member: 'accounting' }] : []),
    ...(opts.leadReads !== undefined ? { leadReadsMemberAnswer: opts.leadReads } : {}),
    log: () => undefined,
  });
  const ask = () =>
    turnContext.run(
      {
        turnId: 'turn-1',
        turnDate: '2026-12-18',
        audienceFloor: async () => ({ capabilities: new Set<string>() }) as never,
      },
      () =>
        runAsRoutedSender(BOARD, () =>
          broker.consult({
            fromAgentSlug: 'management',
            fromTurnId: 'turn-1',
            toAgentSlug: 'accounting',
            request: 'How many invoices are open?',
            callsThisTurn: 0,
            sequence: 1,
            origin: PERSONAL,
            labels: unionLabels([chatLabel]),
            contextKey: CHAT,
            readers,
          } as ConsultRequest),
        ),
    );
  return { ask, told, ledger };
}

describe('a lead carries the answer of a team member that has no identity of its own in the chat', () => {
  it('the member runs, nothing is posted, and the lead gets the readable answer to pass on', async () => {
    const { ask, told, ledger } = setup();
    const out = await ask();
    assert.ok(out.kind === 'answered');
    assert.equal(out.via, 'lead');
    assert.equal(out.contribution.status, 'delivered');
    assert.deepEqual(out.modelView, { kind: 'readable', text: ANSWER });
    // Handed to the lead, which is not yet delivery to the person.
    assert.deepEqual(ledger, [{ status: 'delivered', outcome: 'carried' }]);
    // The member's labels join the lead's turn, bound to the team.
    assert.ok(out.labels.labels.some((l) => l.kind === 'source' && l.system === LEDGER && l.viaTeam === true));
    // The member is told who reads its answer; nothing claims a message of its own.
    assert.equal(told.length, 1);
    assert.match(told[0]!, /You cannot post in that chat yourself, so management reads your answer and passes its content on/);
    assert.doesNotMatch(told[0]!, /posted there as your own message/);
  });

  it('for every cause with people in the chat; never without a chat', async () => {
    for (const cause of ['no_own_bot', 'channel_without_identities', 'not_in_chat', 'direct_chat'] as const) {
      const out = await setup({ delivery: withoutIdentity(cause) }).ask();
      assert.equal(out.kind === 'answered' && out.via, 'lead', cause);
    }
    const { ask, told } = setup({ delivery: withoutIdentity('no_chat') });
    const out = await ask();
    assert.equal(out.kind === 'refused' && out.reason, 'not_connected');
    assert.equal(told.length, 0, 'the member never ran');
  });

  it('outside a team nothing changes: no identity of its own, no consultation', async () => {
    const { ask, told } = setup({ inTeam: false });
    const out = await ask();
    assert.ok(out.kind === 'refused');
    assert.equal(out.reason, 'not_connected');
    assert.match(out.message, /a bot of its own on this channel and add it to this chat/);
    assert.equal(told.length, 0);
  });

  it('a member with its own bot in the chat keeps answering as itself', async () => {
    const { delivery, posted } = ownBotDelivery();
    const { ask, told } = setup({ delivery });
    const out = await ask();
    assert.equal(out.kind === 'answered' && out.via, 'own_message');
    assert.deepEqual(posted.map((p) => p.text), [ANSWER]);
    assert.match(told[0]!, /posted there as your own message/);
  });

  it('an answer the lead may not read reaches nobody: it counts as the member not answering', async () => {
    for (const unreadable of [{ shielded: false }, { surrogateFree: false }, { answer: 'x'.repeat(12_001) }]) {
      const { ask, ledger } = setup(unreadable);
      const out = await ask();
      assert.ok(out.kind === 'answered');
      assert.equal(out.via, 'answer', 'the failure line travels with the lead\'s answer');
      assert.equal(out.contribution.status, 'failed');
      assert.equal(out.contribution.text, 'accounting could not answer right now.');
      assert.equal(out.modelView, undefined);
      assert.ok(!out.labels.labels.some((l) => l.kind === 'source'), 'none of the member\'s labels join the lead\'s turn');
      assert.deepEqual(ledger, [{ status: 'withheld', outcome: 'unreadable' }]);
    }
  });

  it('a failed run is a failure line with the lead\'s answer', async () => {
    const out = await setup({ fail: true }).ask();
    assert.ok(out.kind === 'answered');
    assert.equal(out.via, 'answer');
    assert.equal(out.contribution.status, 'failed');
  });

  it('with reading switched off there is nothing to carry: refused as before', async () => {
    const { ask, told } = setup({ leadReads: false });
    const out = await ask();
    assert.equal(out.kind === 'refused' && out.reason, 'not_connected');
    assert.equal(told.length, 0);
  });
});

describe('what the lead is told about an answer it carries', () => {
  const speaker: AgentSpeaker = { kind: 'agent', agentId: 'b', slug: 'accounting', displayName: 'Accounting' };
  const contribution = { id: 'c1', speaker, text: ANSWER, status: 'delivered' as const };

  it('the result says the user has not seen it, to answer with the facts and whose they are, and never to stay silent', () => {
    const text = contributionModelText(contribution, { kind: 'readable', text: ANSWER }, true);
    const split = splitContributionModelText(text);
    assert.ok(split);
    assert.equal(split.readable, true, 'the lead\'s shield redacts the body, it does not intern it whole');
    assert.equal(split.body, ANSWER);
    assert.match(split.header, /Accounting cannot post in this chat itself, so the user has NOT seen it/);
    assert.match(split.header, /say that they come from Accounting/);
    assert.match(split.header, /say that you cannot show that value in this chat/);
    assert.match(split.header, /Do not answer NO_REPLY/);
    // Nothing was delivered as the member's message, so the turn keeps none.
    assert.equal(deliveredContributionOf(split.header), undefined);
  });

  it('the header names the member it is carried for; one the lead cannot read leaves no wording', () => {
    const header = splitContributionModelText(contributionModelText(contribution, { kind: 'readable', text: ANSWER }, true))!.header;
    assert.deepEqual(carriedContributionOf(header), { id: 'c1', speaker: 'Accounting' });
    const posted = splitContributionModelText(contributionModelText(contribution, { kind: 'readable', text: ANSWER }))!.header;
    assert.equal(carriedContributionOf(posted), undefined);
    const unread = unreadCarriedText({ id: 'c1', speaker: 'Accounting' });
    assert.ok(!unread.includes(ANSWER));
    assert.match(unread, /you could not get Accounting's answer in this chat/);
    assert.equal(splitContributionModelText(unread)?.readable, false);
  });

  it('a posted contribution keeps its header', () => {
    assert.equal(
      contributionModelText(contribution, { kind: 'readable', text: ANSWER }, false),
      contributionModelText(contribution, { kind: 'readable', text: ANSWER }),
    );
    assert.match(contributionModelText(contribution, { kind: 'readable', text: ANSWER }), /the user has it as Accounting's own message/);
  });

  it('a silent end of the turn is asked about as an answer the user still lacks', () => {
    const question = silenceRecheck(['Accounting'], ['Accounting']);
    assert.match(question, /Accounting cannot post in this chat, so the user has seen nothing of what you received/);
    assert.doesNotMatch(question, /nothing beyond what they delivered/);
    assert.match(silenceRecheck(['Accounting']), /the facts Accounting delivered/);
  });
});

describe('the identity judge and an answer the lead carries', () => {
  const lead: AgentSpeaker = { kind: 'agent', agentId: 'm', slug: 'management', displayName: 'Management' };
  const directory = [
    { agentId: 'm', slug: 'management', displayName: 'Management' },
    { agentId: 'b', slug: 'accounting', displayName: 'Accounting' },
    { agentId: 'h', slug: 'hr', displayName: 'HR' },
  ];
  const systemFor = async (messages: Array<{ name: string; text: string; carried?: true }>): Promise<string> => {
    const seen: string[] = [];
    const provider = {
      id: 'fake',
      complete: (req: { system?: unknown }) => {
        seen.push(String(req.system));
        return Promise.resolve({
          content: [{ type: 'text', text: 'PASS' }],
          finishReason: 'stop',
          model: 'fake',
          usage: { inputTokens: 0, outputTokens: 0 },
        });
      },
    } as never;
    const guard = new IdentityGuard({ speaker: lead, directory, judge: createLlmIdentityJudge({ provider, model: 'm' }) });
    await guard.check('Accounting reports 68 open invoices.', undefined, messages.map((m) => m.name), messages);
    return seen[0]!;
  };

  it('may state what the member wrote and say whose it is; a wrong attribution stays blocked', async () => {
    const system = await systemFor([{ name: 'Accounting', text: ANSWER, carried: true }]);
    assert.match(system, /Accounting cannot post in this chat: the user has not seen what Accounting wrote/);
    assert.match(system, /For Accounting, also PASS when the agent states what the message contains/);
    assert.match(system, /BLOCK only when the agent attributes to one of them a statement, figure, opinion, recommendation or decision that its message does not contain\./);
    assert.doesNotMatch(system, /The user already has/);
    assert.doesNotMatch(system, /word for word instead of working with it/);
  });

  it('a posted message next to a carried one keeps its own rule', async () => {
    const system = await systemFor([
      { name: 'Accounting', text: ANSWER, carried: true },
      { name: 'HR', text: '12 people are active.' },
    ]);
    assert.match(system, /The user already has the messages of HR under their names\./);
    assert.match(system, /or reproduces a message of HR largely word for word instead of working with it\./);
  });

  it('a name that also stands on a posted message keeps the rule of posted messages', async () => {
    const system = await systemFor([
      { name: 'Accounting', text: ANSWER, carried: true },
      { name: 'Accounting', text: 'Posted earlier.' },
    ]);
    assert.doesNotMatch(system, /cannot post in this chat/);
    assert.match(system, /The user already has these messages under their names\./);
  });

  it('a withheld answer of the lead does not claim that a carried message stands in the chat', () => {
    const blocked = { code: 'identity_guard_blocked', text: 'Withheld.', locale: 'en' } as SystemNotice;
    const carried = { colleagueMessages: [{ name: 'Accounting', text: ANSWER, carried: true as const }] };
    assert.equal(withColleaguesNote(blocked, carried, undefined).text, 'Withheld.');
    const posted = { colleagueMessages: [{ name: 'HR', text: '12 people are active.' }] };
    assert.match(withColleaguesNote(blocked, posted, undefined).text, /stand on their own/);
  });
});
