import { describe, it, type TestContext } from 'node:test';
import { strict as assert } from 'node:assert';

import { NativeToolRegistry } from '@idaria/orchestrator';
import type { CoreApi } from '@idaria/channel-sdk';

import { ChannelDirectoryRegistry } from '../src/channels/channelDirectoryRegistry.js';
import { DefaultChannelRegistry } from '../src/channels/channelRegistry.js';
import { ChannelTypeClaims, scopeCoreApiToChannel } from '../src/channels/scopedCoreApi.js';
import { liveChannelPluginOnly } from '../src/conductor/awaitResolverV2.js';
import { NotificationRouter } from '../src/platform/notificationRouter.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { UiRouteCatalog } from '../src/platform/uiRouteCatalog.js';
import { ActivationLeases, ActivationRevokedError } from '../src/plugins/activationLease.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import { newTestRouteRegistry } from './_helpers/routeRegistry.js';

/**
 * #2733 / ADR 0448 — a channel activation is a revocable lease.
 *
 * After a rollback or a timeout, what the activation's `ctx` and `coreApi`
 * hand out registers nothing; a handle it returns late is closed only when no
 * newer activation holds the channel; a hot swap or an uninstall during a
 * running activation waits for it; notification handlers and every other
 * contribution are released, one step each.
 */

const CHANNEL_ID = '@test/channel-lease';
const CHANNEL_TYPE = 'lease-chat';
const TIMEOUT_MS = 30;
/** For the cases that are not about the time bound: no timeout under load. */
const RELAXED_TIMEOUT_MS = 5_000;

/** The part of the plugin context the test plugin uses. */
interface TestCtx {
  services: { provide: (name: string, impl: unknown) => () => void };
  notifications: { registerChannel: (channelId: string, handler: () => Promise<void>) => () => void };
}

interface TestHandle {
  close: () => Promise<void>;
}

type TestActivate = (ctx: TestCtx, core: CoreApi, registry: DefaultChannelRegistry) => Promise<TestHandle>;

interface Harness {
  registry: DefaultChannelRegistry;
  services: ServiceRegistry;
  notifications: NotificationRouter;
  /** Prefixes registered through `coreApi.registerRouter`, in order. */
  routers: string[];
  logs: string[];
}

function makeHarness(
  t: TestContext,
  activate: TestActivate,
  options: {
    failingDirectories?: boolean;
    timeoutMs?: number;
    closeTimeoutMs?: number;
    mayActivate?: (id: string) => boolean;
  } = {},
): Harness {
  const logs: string[] = [];
  const capture = (...args: unknown[]): void => {
    logs.push(args.map(String).join(' '));
  };
  t.mock.method(console, 'warn', capture);
  t.mock.method(console, 'error', capture);
  t.mock.method(console, 'log', (): void => undefined);
  const noop = (): void => undefined;
  const entry = {
    plugin: {
      kind: 'channel',
      domain: 'channel.test',
      depends_on: [],
      permissions_summary: {},
      setup_fields: [],
      integrations_summary: [],
      provides: [],
      requires: [],
      jobs: [],
    },
    manifest: { schema_version: '1', identity: { id: CHANNEL_ID, kind: 'channel', domain: 'channel.test' } },
  };
  const services = new ServiceRegistry();
  const notifications = new NotificationRouter();
  const routers: string[] = [];
  const directories = new ChannelDirectoryRegistry(noop);
  const ref: { registry?: DefaultChannelRegistry } = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const deps: any = {
    catalog: { get: () => entry, has: () => true, list: () => [entry], isBundledId: () => false },
    installedRegistry: new InMemoryInstalledRegistry(),
    vault: { get: noop, set: noop, list: () => [] },
    serviceRegistry: services,
    nativeToolRegistry: new NativeToolRegistry(),
    pluginRouteRegistry: newTestRouteRegistry(),
    notificationRouter: notifications,
    uiRouteCatalog: new UiRouteCatalog(),
    jobScheduler: { register: () => noop, stopForPlugin: noop },
    pluginStatusRegistry: { clear: noop, set: noop },
    channelKeyDirectories: directories,
    ...(options.failingDirectories
      ? {
          directories: {
            unregisterChannel: () => {
              throw new Error('sentinel: directory release failed');
            },
          },
        }
      : {}),
    activateTimeoutMs: options.timeoutMs ?? TIMEOUT_MS,
    ...(options.closeTimeoutMs !== undefined ? { closeTimeoutMs: options.closeTimeoutMs } : {}),
    ...(options.mayActivate ? { mayActivate: options.mayActivate } : {}),
    resolver: {
      resolve: async () => ({
        activate: (ctx: TestCtx, core: CoreApi) => activate(ctx, core, ref.registry!),
      }),
      invalidate: noop,
    },
    coreApi: {
      log: noop,
      registerRoute: noop,
      registerRosterProvider: noop,
      registerRouter: (_channelId: string, prefix: string) => {
        routers.push(prefix);
      },
    },
    routes: { setActive: noop, deactivateChannel: noop },
    webSockets: { setActive: noop, deactivateChannel: noop },
  };
  const registry = new DefaultChannelRegistry(deps);
  ref.registry = registry;
  return { registry, services, notifications, routers, logs };
}

/** A promise the test resolves by hand. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/** Let the late path of a timed-out activation run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve));
}

/** What a call did: its error name, or its result. */
function outcome(call: () => unknown): string {
  try {
    return `ok:${String(call())}`;
  } catch (err) {
    return err instanceof Error ? err.name : String(err);
  }
}

void describe('a channel activation is revocable (ADR 0448)', () => {
  void it('an activation that registers after its timeout registers nothing; a running retry keeps its routes and claims', async (t) => {
    const late = gate();
    const lateDone = gate();
    let attempt = 0;
    let firstClosed = 0;
    const lateOutcomes: Record<string, string> = {};
    const h = makeHarness(t, async (ctx, core, reg) => {
      attempt += 1;
      reg.claimChannelType(CHANNEL_ID, CHANNEL_TYPE);
      ctx.services.provide('leaseProbe', { attempt });
      core.registerRouter(CHANNEL_ID, `/attempt-${String(attempt)}`, {} as never);
      if (attempt === 1) {
        await late.wait;
        lateOutcomes['services.provide'] = outcome(() => ctx.services.provide('leaseLate', {}));
        lateOutcomes['notifications.registerChannel'] = outcome(() =>
          ctx.notifications.registerChannel('late-chat', async () => undefined),
        );
        lateOutcomes['coreApi.registerRouter'] = outcome(() => core.registerRouter(CHANNEL_ID, '/late', {} as never));
        lateOutcomes['coreApi.registerRosterProvider'] = outcome(() =>
          core.registerRosterProvider?.(CHANNEL_ID, { channelType: 'late-chat' } as never),
        );
        lateDone.open();
        return {
          close: async () => {
            firstClosed += 1;
          },
        };
      }
      return { close: async () => undefined };
    });

    await assert.rejects(h.registry.activate(CHANNEL_ID), /timed out/);
    assert.equal(h.registry.channelTypeOwner(CHANNEL_TYPE), undefined, 'the timed-out activation was rolled back');
    assert.equal(h.services.has('leaseProbe'), false);

    await h.registry.activate(CHANNEL_ID);
    assert.equal(h.registry.isActive(CHANNEL_ID), true, 'the retry is up');

    late.open();
    await lateDone.wait;
    await settle();

    assert.deepEqual(lateOutcomes, {
      'services.provide': 'ActivationRevokedError',
      'notifications.registerChannel': 'ActivationRevokedError',
      'coreApi.registerRouter': 'ActivationRevokedError',
      'coreApi.registerRosterProvider': 'ActivationRevokedError',
    });
    assert.equal(h.services.has('leaseLate'), false);
    assert.deepEqual(h.notifications.list(), []);
    assert.deepEqual(h.routers, ['/attempt-1', '/attempt-2'], 'no route of the late call');
    assert.equal(h.registry.channelTypeOwner('late-chat'), undefined);
    // the retry keeps what it registered
    assert.deepEqual(h.services.get<{ attempt: number }>('leaseProbe'), { attempt: 2 });
    assert.equal(h.registry.channelTypeOwner(CHANNEL_TYPE), CHANNEL_ID);
    assert.equal(h.registry.isActive(CHANNEL_ID), true);
    // its late handle stays open: closing it could act on the retry's state
    assert.equal(firstClosed, 0);
    assert.ok(h.logs.some((l) => l.includes('left open because a newer activation holds the plugin')));
  });

  void it('a late handle is closed when no newer activation holds the channel; its late claim is refused', async (t) => {
    const late = gate();
    let closed = 0;
    let lateClaim: boolean | undefined;
    const h = makeHarness(t, async (_ctx, _core, reg) => {
      await late.wait;
      // the path a kernel service takes for the plugin (`holdsChannelType`)
      lateClaim = reg.claimChannelType(CHANNEL_ID, CHANNEL_TYPE);
      return {
        close: async () => {
          closed += 1;
        },
      };
    });

    await assert.rejects(h.registry.activate(CHANNEL_ID), /timed out/);
    late.open();
    await settle();

    assert.equal(closed, 1);
    assert.equal(lateClaim, false);
    assert.equal(h.registry.channelTypeOwner(CHANNEL_TYPE), undefined);
    assert.equal(h.registry.isActive(CHANNEL_ID), false);
    assert.ok(h.logs.some((l) => l.includes('closed the late handle')));
  });

  void it('a late failure of a timed-out activation is logged, not swallowed', async (t) => {
    const late = gate();
    const h = makeHarness(t, async () => {
      await late.wait;
      throw new Error('sentinel: failed after the timeout');
    });

    await assert.rejects(h.registry.activate(CHANNEL_ID), /timed out/);
    late.open();
    await settle();

    assert.ok(h.logs.some((l) => l.includes('failed later') && l.includes('sentinel: failed after the timeout')));
  });

  void it('a hot swap during a running activation waits for it and leaves one state', async (t) => {
    const running = gate();
    let attempt = 0;
    const closed: number[] = [];
    const h = makeHarness(t, async (ctx, _core, reg) => {
      attempt += 1;
      const mine = attempt;
      reg.claimChannelType(CHANNEL_ID, CHANNEL_TYPE);
      ctx.services.provide('leaseProbe', { attempt: mine });
      if (mine === 1) await running.wait;
      return {
        close: async () => {
          closed.push(mine);
        },
      };
    }, { timeoutMs: RELAXED_TIMEOUT_MS });

    const first = h.registry.activate(CHANNEL_ID);
    // the swap: deactivate the old version, then activate the new one
    const swap = (async () => {
      await h.registry.deactivate(CHANNEL_ID);
      await h.registry.activate(CHANNEL_ID);
    })();
    await settle();
    running.open();
    await Promise.all([first, swap]);

    assert.deepEqual(closed, [1], 'the old instance was closed after it came up');
    assert.equal(h.registry.isActive(CHANNEL_ID), true);
    assert.deepEqual(h.services.get<{ attempt: number }>('leaseProbe'), { attempt: 2 }, 'the new instance is the active one');
    assert.equal(h.registry.channelTypeOwner(CHANNEL_TYPE), CHANNEL_ID);
  });

  void it('an uninstall during a running activation leaves nothing up', async (t) => {
    const running = gate();
    const closed: string[] = [];
    const h = makeHarness(t, async (ctx, _core, reg) => {
      reg.claimChannelType(CHANNEL_ID, CHANNEL_TYPE);
      ctx.services.provide('leaseProbe', {});
      ctx.notifications.registerChannel(CHANNEL_TYPE, async () => undefined);
      await running.wait;
      return {
        close: async () => {
          closed.push('closed');
        },
      };
    }, { timeoutMs: RELAXED_TIMEOUT_MS });

    const activation = h.registry.activate(CHANNEL_ID);
    const uninstall = h.registry.deactivate(CHANNEL_ID);
    running.open();
    await Promise.all([activation, uninstall]);

    assert.deepEqual(closed, ['closed']);
    assert.equal(h.registry.isActive(CHANNEL_ID), false);
    assert.equal(h.registry.channelTypeOwner(CHANNEL_TYPE), undefined);
    assert.equal(h.services.has('leaseProbe'), false);
    assert.deepEqual(h.notifications.list(), []);
  });

  void it('notification handlers are released on rollback and on deactivate', async (t) => {
    let fail = true;
    const h = makeHarness(t, async (ctx) => {
      ctx.notifications.registerChannel(CHANNEL_TYPE, async () => undefined);
      if (fail) throw new Error('sentinel: after the handler');
      return { close: async () => undefined };
    });

    await assert.rejects(h.registry.activate(CHANNEL_ID), /sentinel: after the handler/);
    assert.deepEqual(h.notifications.list(), [], 'released by the rollback');

    fail = false;
    await h.registry.activate(CHANNEL_ID);
    assert.deepEqual(h.notifications.list(), [CHANNEL_TYPE], 'the retry registers it again');

    // close() forgets its disposer; deactivate releases it by plugin id
    await h.registry.deactivate(CHANNEL_ID);
    assert.deepEqual(h.notifications.list(), []);
  });

  // Two reactivations that overlap: the second activate() arrives while the
  // first deactivate() still waits in close(). It must not come up only to have
  // its lease revoked and its registrations released by that deactivate().
  void it('an activation during a running deactivation waits for it and stays live', async (t) => {
    const closing = gate();
    let attempt = 0;
    const h = makeHarness(
      t,
      async (ctx, core, reg) => {
        attempt += 1;
        const mine = attempt;
        reg.claimChannelType(CHANNEL_ID, CHANNEL_TYPE);
        ctx.services.provide('leaseProbe', { attempt: mine });
        core.registerRouter(CHANNEL_ID, `/attempt-${String(mine)}`, {} as never);
        return {
          close: async () => {
            if (mine === 1) await closing.wait;
          },
        };
      },
      { timeoutMs: RELAXED_TIMEOUT_MS },
    );
    await h.registry.activate(CHANNEL_ID);

    const deactivation = h.registry.deactivate(CHANNEL_ID);
    const reactivation = h.registry.activate(CHANNEL_ID);
    await settle();
    assert.equal(attempt, 1, 'the activation waits for the deactivation');
    closing.open();
    await Promise.all([deactivation, reactivation]);

    assert.equal(h.registry.isActive(CHANNEL_ID), true);
    assert.equal(h.registry.hasLiveActivation(CHANNEL_ID), true, 'its lease is live');
    assert.equal(h.registry.channelTypeOwner(CHANNEL_TYPE), CHANNEL_ID, 'its claim stands');
    assert.deepEqual(h.services.get<{ attempt: number }>('leaseProbe'), { attempt: 2 });
    assert.deepEqual(h.routers, ['/attempt-1', '/attempt-2']);
  });

  // Every later lifecycle call of the id waits for the running deactivation.
  void it('a hanging close() does not wedge the id', async (t) => {
    let attempt = 0;
    const h = makeHarness(
      t,
      async (ctx, _core, reg) => {
        attempt += 1;
        const mine = attempt;
        reg.claimChannelType(CHANNEL_ID, CHANNEL_TYPE);
        ctx.services.provide('leaseProbe', { attempt: mine });
        return { close: () => (mine === 1 ? new Promise<void>(() => undefined) : Promise.resolve()) };
      },
      { timeoutMs: RELAXED_TIMEOUT_MS, closeTimeoutMs: TIMEOUT_MS },
    );
    await h.registry.activate(CHANNEL_ID);

    await Promise.all([h.registry.deactivate(CHANNEL_ID), h.registry.activate(CHANNEL_ID)]);

    assert.ok(h.logs.some((l) => l.includes('error closing') && l.includes('timed out')), 'the hanging close() is logged');
    assert.equal(h.registry.isActive(CHANNEL_ID), true);
    assert.deepEqual(h.services.get<{ attempt: number }>('leaseProbe'), { attempt: 2 });

    await h.registry.deactivate(CHANNEL_ID);
    assert.equal(h.registry.isActive(CHANNEL_ID), false, 'a later uninstall goes through');
    assert.equal(h.services.has('leaseProbe'), false);
  });

  void it('a restart overtaken by an uninstall does not bring the channel back', async (t) => {
    const closing = gate();
    let allowed = true;
    let attempt = 0;
    const h = makeHarness(
      t,
      async () => {
        attempt += 1;
        return { close: () => closing.wait };
      },
      { timeoutMs: RELAXED_TIMEOUT_MS, mayActivate: () => allowed },
    );
    await h.registry.activate(CHANNEL_ID);

    const restart = (async () => {
      await h.registry.deactivate(CHANNEL_ID);
      await h.registry.activate(CHANNEL_ID);
    })();
    const refused = assert.rejects(restart, { code: 'activation_not_allowed' });
    // the uninstall: no activation from here on, then take the channel down
    allowed = false;
    const uninstall = h.registry.deactivate(CHANNEL_ID);
    closing.open();
    await Promise.all([uninstall, refused]);

    assert.equal(attempt, 1);
    assert.equal(h.registry.isActive(CHANNEL_ID), false);
    assert.equal(h.registry.hasLiveActivation(CHANNEL_ID), false);
  });

  void it('a failing release step does not keep the others from running', async (t) => {
    const h = makeHarness(
      t,
      async (ctx, _core, reg) => {
        reg.claimChannelType(CHANNEL_ID, CHANNEL_TYPE);
        ctx.services.provide('leaseProbe', {});
        throw new Error('sentinel: activation failed');
      },
      { failingDirectories: true },
    );

    await assert.rejects(h.registry.activate(CHANNEL_ID), /sentinel: activation failed/);

    assert.equal(h.registry.channelTypeOwner(CHANNEL_TYPE), undefined, 'claims after the failing step are released');
    assert.equal(h.services.has('leaseProbe'), false, 'services after the failing step are released');
    assert.ok(h.logs.some((l) => l.includes('releasing directory sources') && l.includes('sentinel: directory release failed')));
  });
});

void describe('the core API of a revoked activation (ADR 0448)', () => {
  void it('throws on a registration, drops an event, refuses a turn and claims no type', async () => {
    const leases = new ActivationLeases();
    const lease = leases.begin(CHANNEL_ID);
    const claims = new ChannelTypeClaims();
    const emitted: unknown[] = [];
    const registered: unknown[] = [];
    const core = {
      log: () => undefined,
      registerRoute: () => undefined,
      registerRouter: () => undefined,
      resolveIdentity: async () => ({}),
      handleTurnStream: async function* () {
        yield* [];
      },
      emitConversationEvent: (event: unknown) => emitted.push(event),
      emitConversationMessage: (event: unknown) => emitted.push(event),
      registerRosterProvider: (_id: string, provider: unknown) => registered.push(provider),
    } as unknown as CoreApi;
    const scoped = scopeCoreApiToChannel(core, CHANNEL_ID, claims, () => undefined, lease);

    leases.revoke(lease, 'timed out');

    assert.throws(() => scoped.registerRouter(CHANNEL_ID, '/x', {} as never), ActivationRevokedError);
    assert.throws(
      () => scoped.registerRosterProvider?.(CHANNEL_ID, { channelType: CHANNEL_TYPE } as never),
      ActivationRevokedError,
    );
    scoped.emitConversationEvent?.({ channelType: CHANNEL_TYPE } as never);
    // a membership event may leave the type out; it is dropped as well
    scoped.emitConversationEvent?.({ conversationId: 'c-1' } as never);
    scoped.emitConversationMessage?.({ channelType: CHANNEL_TYPE } as never);
    await assert.rejects(async () => {
      for await (const _event of scoped.handleTurnStream({ text: 'hi' } as never)) {
        // a refused turn yields nothing
      }
    }, /activation this core API belongs to has ended/);
    assert.deepEqual(emitted, []);
    assert.deepEqual(registered, []);
    assert.equal(claims.ownerOf(CHANNEL_TYPE), undefined);
  });
});

void describe('an await facade of an ended channel activation (ADR 0448)', () => {
  void it('holds no channel type while no activation of the channel plugin runs or is active', () => {
    const live = new Set<string>([CHANNEL_ID]);
    const holds = liveChannelPluginOnly(
      () => true,
      (pluginId) => pluginId.startsWith('@test/channel'),
      (pluginId) => live.has(pluginId),
    );

    assert.equal(holds(CHANNEL_ID, CHANNEL_TYPE), true);
    live.delete(CHANNEL_ID);
    assert.equal(holds(CHANNEL_ID, CHANNEL_TYPE), false, 'rolled back, timed out or deactivated');
    assert.equal(holds('@test/bundled-module', CHANNEL_TYPE), true, 'not a channel plugin: unchanged');
  });
});
