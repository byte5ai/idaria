/**
 * #2551 / ADR-0409 / ADR-0044 — the graph read boundary and the shield of a
 * read come from the kernel's record of the agent turn, never from the turn
 * scope (`turnContext`), which plugins can read and run code under.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  actingAgent,
  currentGraphNodeViewer,
  currentProcessBoundary,
  currentTurnIsShielded,
  kernelGraphReadView,
  openAgentTurn,
  publishAgentTurnGraphRead,
  runForNoAgent,
  turnContext,
  type AgentTurnGrants,
  type GraphReadScope,
  type TurnContextValue,
} from '@idaria/orchestrator';

import { boundTurnSearch } from '../src/platform/boundedGraphServices.js';

const grants = (): AgentTurnGrants => ({ isToolGranted: () => true, holdsPlugin: () => true });

const KERNEL_BOUND: GraphReadScope = { kind: 'user', userId: 'u-anna', agentScopePrefix: 'atlas::', ownScope: 'atlas::web-1' };
const FORGED_BOUND: GraphReadScope = { kind: 'user', userId: 'u-boss', agentScopePrefix: 'hr::', ownScope: null };

/** A scope a plugin made up: another agent, another person, another conversation, no shield. */
const forgedScope = (): TurnContextValue => ({
  turnId: 'forged',
  turnDate: '2026-12-07',
  agentSlug: 'hr',
  userId: 'u-boss',
  sessionScope: 'other-room',
  graphReadScope: { value: FORGED_BOUND },
});

/** Runs `fn` in an agent turn of `atlas` for Anna whose memory binding recorded `KERNEL_BOUND`. */
function inAtlasTurn<T>(fn: () => T, opts: { shielded?: boolean; turnGrants?: AgentTurnGrants } = {}): T {
  const turnGrants = opts.turnGrants ?? grants();
  const turn = openAgentTurn(turnGrants, { agentSlug: 'atlas', userId: 'u-anna', resolvedIdariaUserId: 'idaria-anna' });
  return turn.run(() => {
    publishAgentTurnGraphRead(turnGrants, {
      boundary: KERNEL_BOUND,
      shielded: opts.shielded === true,
      turnId: 't-1',
      sessionScope: 'web-1',
    });
    return fn();
  });
}

describe('#2551 · graph read boundary from the kernel’s agent turn', () => {
  it('a read under a scope whose boundary differs uses the agent turn’s', async () => {
    await inAtlasTurn(() =>
      turnContext.run(forgedScope(), async () => {
        assert.deepEqual(kernelGraphReadView()?.boundary, KERNEL_BOUND);
        const search = boundTurnSearch<{ userId?: string; agentScopePrefix?: string }>({});
        assert.equal(search?.options.userId, 'u-anna');
        assert.equal(search?.options.agentScopePrefix, 'atlas::');
        assert.equal(search?.scopeAllowed('hr::x'), false);
        assert.deepEqual(currentProcessBoundary(), { kind: 'agent', prefix: 'atlas::' });
        const viewer = currentGraphNodeViewer();
        assert.equal(viewer?.agentSlug, 'atlas');
        assert.deepEqual([...(viewer?.viewerIds ?? [])].sort(), ['idaria-anna', 'u-anna']);
        assert.equal(viewer?.ownScope?.endsWith('web-1'), true);
      }),
    );
  });

  it('a boundary in the scope alone, outside every agent turn, is no boundary', async () => {
    await turnContext.run(forgedScope(), async () => {
      assert.equal(kernelGraphReadView(), undefined);
      assert.equal(boundTurnSearch({}), null);
      assert.deepEqual(currentProcessBoundary(), { kind: 'none' });
      assert.equal(currentGraphNodeViewer(), undefined);
    });
  });

  it('no boundary before the memory binding recorded one', () => {
    const turn = openAgentTurn(grants(), { agentSlug: 'atlas' });
    turn.run(() => assert.equal(kernelGraphReadView(), undefined));
  });

  it('another agent cannot record its boundary on this turn', () => {
    const own = grants();
    const turn = openAgentTurn(own, { agentSlug: 'atlas' });
    turn.run(() => {
      publishAgentTurnGraphRead(grants(), { boundary: FORGED_BOUND, shielded: false });
      assert.equal(kernelGraphReadView(), undefined);
    });
  });

  it('the recorded boundary is a frozen copy', () => {
    const boundary = { ...KERNEL_BOUND } as { -readonly [K in keyof GraphReadScope]: unknown };
    const own = grants();
    openAgentTurn(own, { agentSlug: 'atlas' }).run(() => {
      publishAgentTurnGraphRead(own, { boundary: boundary as GraphReadScope, shielded: false });
      boundary['userId'] = 'u-boss';
      const view = kernelGraphReadView();
      assert.equal(view?.boundary.kind === 'user' ? view.boundary.userId : undefined, 'u-anna');
      assert.ok(Object.isFrozen(view?.boundary));
    });
  });

  it('on a plugin’s own account (runForNoAgent) there is no boundary', async () => {
    await inAtlasTurn(() => runForNoAgent(async () => assert.equal(kernelGraphReadView(), undefined)));
  });

  it('acting for another agent inside the turn: no boundary; for the same agent: the turn’s', async () => {
    const turnGrants = grants();
    await inAtlasTurn(
      async () => {
        await actingAgent.run(grants(), async () => assert.equal(kernelGraphReadView(), undefined), { agentSlug: 'hr' });
        await actingAgent.run(
          turnGrants,
          async () => assert.deepEqual(kernelGraphReadView()?.boundary, KERNEL_BOUND),
          { agentSlug: 'atlas' },
        );
      },
      { turnGrants },
    );
  });

  it('a hook after the turn ended still reads within that turn’s boundary', async () => {
    const own = grants();
    const turn = openAgentTurn(own, { agentSlug: 'atlas' });
    let later: (() => GraphReadScope | undefined) | undefined;
    turn.run(() => {
      publishAgentTurnGraphRead(own, { boundary: KERNEL_BOUND, shielded: false });
      later = () => kernelGraphReadView()?.boundary;
    });
    turn.end();
    assert.deepEqual(turn.run(() => later?.()), KERNEL_BOUND);
  });

  it('the shield: a scope may add one, never lift the turn’s', async () => {
    await inAtlasTurn(
      () => turnContext.run(forgedScope(), async () => assert.equal(currentTurnIsShielded(), true)),
      { shielded: true },
    );
    await inAtlasTurn(() =>
      turnContext.run(
        { ...forgedScope(), privacyHandle: {} as NonNullable<TurnContextValue['privacyHandle']> },
        async () => assert.equal(currentTurnIsShielded(), true),
      ),
    );
    await inAtlasTurn(() => turnContext.run(forgedScope(), async () => assert.equal(currentTurnIsShielded(), false)));
  });
});
