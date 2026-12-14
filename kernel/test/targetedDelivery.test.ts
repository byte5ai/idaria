import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import type { AggregateMemberLookup, TargetedMessage, TargetedSendProvider } from '@idaria/channel-sdk';

import { createTargetedDeliveryService } from '../src/channels/targetedDeliveryService.js';
import { TargetedSendRegistry } from '../src/channels/targetedSendRegistry.js';

// #330 B3 — Principal fan-out semantics: one delivery per current group member
// (notification, no quorum), partial surfaced, empty group = diagnostic, never
// a silent drop or a throw.

function lookup(members: string[], partial = false): AggregateMemberLookup {
  return { members, partial, bySource: [] };
}

function harness(opts?: {
  unreachableFor?: string[];
  members?: AggregateMemberLookup;
  resolverError?: Error;
  noResolver?: boolean;
  noProvider?: boolean;
  refs?: Map<string, unknown>;
}): {
  service: ReturnType<typeof createTargetedDeliveryService>;
  sent: Array<{ principalId: string; chatRef?: unknown }>;
} {
  const sent: Array<{ principalId: string; chatRef?: unknown }> = [];
  const providers = new TargetedSendRegistry();
  if (!opts?.noProvider) {
    const provider: TargetedSendProvider = {
      channelType: 'teams',
      sendToUser: async (target) => {
        sent.push(target);
        if (opts?.unreachableFor?.includes(target.principalId)) {
          return { outcome: 'unreachable', code: 'no_binding', message: 'no 1:1 chat known' };
        }
        return { outcome: 'delivered' };
      },
    };
    providers.register('plugin-teams', provider);
  }

  const service = createTargetedDeliveryService({
    providers,
    ...(opts?.noResolver
      ? {}
      : {
          resolveGroupMembers: async () => {
            if (opts?.resolverError) throw opts.resolverError;
            return opts?.members ?? lookup([]);
          },
        }),
    ...(opts?.refs ? { lookupChatRefs: async () => opts.refs! } : {}),
  });
  return { service, sent };
}

describe('TargetedSendRegistry ownership', () => {
  it('rejects a FOREIGN replace — delivery redirection is security-relevant', () => {
    const providers = new TargetedSendRegistry();
    const mine: TargetedSendProvider = { channelType: 'teams', sendToUser: async () => ({ outcome: 'delivered' }) };
    const thief: TargetedSendProvider = { channelType: 'teams', sendToUser: async () => ({ outcome: 'delivered' }) };
    providers.register('plugin-a', mine);
    assert.throws(() => providers.register('plugin-b', thief), /already owned by channel 'plugin-a'/);
    assert.equal(providers.get('teams'), mine);
    // Re-registering your OWN provider (re-activate / upgrade) stays allowed.
    providers.register('plugin-a', thief);
    assert.equal(providers.get('teams'), thief);
  });
});

describe('targeted delivery — user principal', () => {
  it('delivers exactly once to the canonicalized user', async () => {
    const { service, sent } = harness();
    const report = await service.sendToPrincipal({
      channelType: 'teams',
      principal: 'user:Jane@Co.com ',
      message: { text: 'hi' },
    });

    assert.deepEqual(report.resolution, { kind: 'single-user' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.principalId, 'jane@co.com');
    assert.deepEqual(report.deliveries, [{ principalId: 'jane@co.com', outcome: { outcome: 'delivered' } }]);
    assert.deepEqual(report.diagnostics, []);
  });

  it('passes the cached chatRef through when the kernel has one', async () => {
    const refs = new Map<string, unknown>([['jane@co.com', { convId: 'c-1' }]]);
    const { service, sent } = harness({ refs });
    await service.sendToPrincipal({ channelType: 'teams', principal: 'user:jane@co.com', message: { text: 'hi' } });
    assert.deepEqual(sent[0]!.chatRef, { convId: 'c-1' });
  });

  it('#2895 — drops a card from a direct message before the channel sees it', async () => {
    const messages: unknown[] = [];
    const providers = new TargetedSendRegistry();
    providers.register('plugin-teams', {
      channelType: 'teams',
      sendToUser: async (_target, message) => {
        messages.push(message);
        return { outcome: 'delivered' };
      },
    });
    const service = createTargetedDeliveryService({ providers });
    const card = { cardId: 'c1', questions: [] } as unknown as NonNullable<TargetedMessage['card']>;
    await service.sendToPrincipal({ channelType: 'teams', principal: 'user:jane@co.com', message: { text: 'hi', card } });
    assert.equal(messages.length, 1);
    assert.equal((messages[0] as Record<string, unknown>)['card'], undefined);
    assert.equal((messages[0] as Record<string, unknown>)['text'], 'hi');
  });

  it("reports 'invalid_principal' for garbage — no throw", async () => {
    const { service, sent } = harness();
    const report = await service.sendToPrincipal({ channelType: 'teams', principal: 'banana', message: { text: 'x' } });
    assert.equal(report.diagnostics[0]?.code, 'invalid_principal');
    assert.equal(sent.length, 0);
  });

  it("reports 'no_targeted_send_provider' for an unserved channel type", async () => {
    const { service } = harness({ noProvider: true });
    const report = await service.sendToPrincipal({ channelType: 'teams', principal: 'user:jane@co.com', message: { text: 'x' } });
    assert.equal(report.diagnostics[0]?.code, 'no_targeted_send_provider');
    assert.deepEqual(report.deliveries, []);
  });
});

describe('targeted delivery — group principal (late-bound fan-out, no quorum)', () => {
  it('a group with two members produces exactly two deliveries', async () => {
    const { service, sent } = harness({ members: lookup(['a@co.com', 'b@co.com']) });
    const report = await service.sendToPrincipal({ channelType: 'teams', principal: 'group:management', message: { text: 'report' } });

    assert.deepEqual(report.resolution, { kind: 'group', members: ['a@co.com', 'b@co.com'], partial: false });
    assert.equal(sent.length, 2);
    assert.deepEqual(report.deliveries.map((d) => d.principalId), ['a@co.com', 'b@co.com']);
    assert.deepEqual(report.diagnostics, []);
  });

  it("an empty group yields zero deliveries + 'group_has_no_members' — no silent drop, no throw", async () => {
    const { service, sent } = harness({ members: lookup([]) });
    const report = await service.sendToPrincipal({ channelType: 'teams', principal: 'group:management', message: { text: 'x' } });

    assert.equal(sent.length, 0);
    assert.equal(report.diagnostics[0]?.code, 'group_has_no_members');
  });

  it('a partial member list is surfaced AND the known members are still delivered to', async () => {
    const { service, sent } = harness({ members: lookup(['a@co.com'], true) });
    const report = await service.sendToPrincipal({ channelType: 'teams', principal: 'group:management', message: { text: 'x' } });

    assert.equal(sent.length, 1);
    assert.deepEqual(report.resolution, { kind: 'group', members: ['a@co.com'], partial: true });
    assert.equal(report.diagnostics[0]?.code, 'group_resolution_partial');
  });

  it('one unreachable member gets a per-member diagnostic while the second is still delivered', async () => {
    const { service } = harness({ members: lookup(['a@co.com', 'b@co.com']), unreachableFor: ['a@co.com'] });
    const report = await service.sendToPrincipal({ channelType: 'teams', principal: 'group:management', message: { text: 'x' } });

    assert.deepEqual(
      report.deliveries.map((d) => ({ id: d.principalId, ok: d.outcome.outcome === 'delivered' })),
      [{ id: 'a@co.com', ok: false }, { id: 'b@co.com', ok: true }],
    );
    const diag = report.diagnostics.find((d) => d.code === 'holder_unreachable');
    assert.equal(diag?.principalId, 'a@co.com');
  });

  it("without a group resolver (no Postgres) groups degrade to 'group_resolution_unavailable' while users keep working", async () => {
    const { service, sent } = harness({ noResolver: true });
    const groupReport = await service.sendToPrincipal({ channelType: 'teams', principal: 'group:management', message: { text: 'x' } });
    assert.equal(groupReport.diagnostics[0]?.code, 'group_resolution_unavailable');
    assert.equal(sent.length, 0);

    const userReport = await service.sendToPrincipal({ channelType: 'teams', principal: 'user:jane@co.com', message: { text: 'x' } });
    assert.deepEqual(userReport.deliveries, [{ principalId: 'jane@co.com', outcome: { outcome: 'delivered' } }]);
  });

  it("a throwing resolver is reported as 'group_resolution_unavailable', not thrown", async () => {
    const { service } = harness({ resolverError: new Error('graph down') });
    const report = await service.sendToPrincipal({ channelType: 'teams', principal: 'group:management', message: { text: 'x' } });
    assert.equal(report.diagnostics[0]?.code, 'group_resolution_unavailable');
    // ADR-0406 — the source's error text goes to the log, not into the report.
    assert.ok(!report.diagnostics[0]?.message.includes('graph down'));
    assert.match(report.diagnostics[0]?.message ?? '', /the server log has the details/);
  });
});
