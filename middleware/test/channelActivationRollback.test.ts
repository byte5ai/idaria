import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import { ChannelDirectoryRegistry } from '../src/channels/channelDirectoryRegistry.js';
import { DefaultChannelRegistry } from '../src/channels/channelRegistry.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';

/**
 * A channel plugin whose `activate()` throws after it registered something
 * never reaches the handle map, so no later deactivate() cleans up after it.
 * The registry rolls back on the failure instead: the channel-type claim, the
 * directory entry and what the context handed out (routes, services, tools,
 * jobs) go, as in the tool runtime. A retry then starts clean, and another
 * plugin is not shut out of the type by a plugin that never came up.
 */

const CHANNEL_ID = '@test/channel-rollback';
const OTHER_ID = '@test/channel-other';
const CHANNEL_TYPE = 'rollback-chat';

interface Disposed {
  routes: string[];
  services: string[];
  tools: string[];
  jobs: string[];
}

/** The part of the plugin context the test plugin uses. */
interface TestCtx {
  services: { provide: (name: string, impl: unknown) => () => void };
}

type TestActivate = (registry: DefaultChannelRegistry, directories: ChannelDirectoryRegistry, ctx: TestCtx) => Promise<unknown>;

function makeRegistry(activate: TestActivate, activateTimeoutMs?: number): {
  registry: DefaultChannelRegistry;
  directories: ChannelDirectoryRegistry;
  disposed: Disposed;
} {
  const noop = (): void => undefined;
  const unsub = (): (() => void) => () => undefined;
  const disposed: Disposed = { routes: [], services: [], tools: [], jobs: [] };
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
  const directories = new ChannelDirectoryRegistry(noop);
  const providers = new Map<string, string>();
  // the resolver runs after construction; it reads the registry from here
  const ref: { registry?: DefaultChannelRegistry } = {};
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const deps: any = {
    catalog: { get: () => entry, has: () => true, list: () => [entry], isBundledId: () => false },
    installedRegistry: new InMemoryInstalledRegistry(),
    vault: { get: noop, set: noop, list: () => [] },
    // like the real ServiceRegistry: a live name cannot be provided twice
    serviceRegistry: {
      get: () => undefined,
      has: (name: string) => providers.has(name),
      provide: (name: string, _impl: unknown, owner: string) => {
        if (providers.has(name)) throw new Error(`duplicate provider for '${name}'`);
        providers.set(name, owner);
        return () => providers.delete(name);
      },
      replace: unsub,
      disposeBySource: (id: string) => {
        disposed.services.push(id);
        for (const [name, owner] of providers) if (owner === id) providers.delete(name);
      },
    },
    nativeToolRegistry: {
      register: noop,
      unregister: noop,
      list: () => [],
      unregisterBySource: (id: string) => disposed.tools.push(id),
    },
    pluginRouteRegistry: { register: noop, disposeBySource: (id: string) => disposed.routes.push(id) },
    notificationRouter: { registerChannel: unsub },
    uiRouteCatalog: { disposeBySource: noop },
    jobScheduler: { stopForPlugin: (id: string) => disposed.jobs.push(id) },
    pluginStatusRegistry: { clear: noop },
    channelKeyDirectories: directories,
    resolver: {
      resolve: async () => ({ activate: (ctx: TestCtx) => activate(ref.registry!, directories, ctx) }),
      invalidate: noop,
    },
    coreApi: { log: noop, registerRoute: noop, registerRouter: noop },
    routes: { setActive: noop, deactivateChannel: noop },
    webSockets: { setActive: noop, deactivateChannel: noop },
    ...(activateTimeoutMs !== undefined ? { activateTimeoutMs } : {}),
  };
  const registry = new DefaultChannelRegistry(deps);
  ref.registry = registry;
  return { registry, directories, disposed };
}

/** What a channel does early in activate(): claim its type, list its keys, publish a service. */
function contribute(registry: DefaultChannelRegistry, directories: ChannelDirectoryRegistry, ctx: TestCtx): void {
  assert.equal(registry.claimChannelType(CHANNEL_ID, CHANNEL_TYPE), true);
  directories.register({ channelType: CHANNEL_TYPE, originPluginId: CHANNEL_ID, listKeys: async () => [] });
  ctx.services.provide('rollbackTestService', {});
}

void describe('a failed channel activation leaves nothing behind', () => {
  void it('releases the claim, the directory entry and what the context handed out', async () => {
    const { registry, directories, disposed } = makeRegistry(async (reg, dirs, ctx) => {
      contribute(reg, dirs, ctx);
      throw new Error('sentinel: activate failed after registering');
    });

    await assert.rejects(registry.activate(CHANNEL_ID), /sentinel: activate failed after registering/);

    assert.equal(registry.isActive(CHANNEL_ID), false);
    assert.equal(registry.channelTypeOwner(CHANNEL_TYPE), undefined, 'the claim is released');
    assert.deepEqual(directories.types(), [], 'the directory entry is gone');
    assert.deepEqual(disposed, { routes: [CHANNEL_ID], services: [CHANNEL_ID], tools: [CHANNEL_ID], jobs: [CHANNEL_ID] });
  });

  void it('another plugin can claim the type the failed one had claimed', async () => {
    const { registry } = makeRegistry(async (reg, dirs, ctx) => {
      contribute(reg, dirs, ctx);
      throw new Error('sentinel');
    });

    await assert.rejects(registry.activate(CHANNEL_ID), /sentinel/);

    assert.equal(registry.claimChannelType(OTHER_ID, CHANNEL_TYPE), true);
    assert.equal(registry.channelTypeOwner(CHANNEL_TYPE), OTHER_ID);
  });

  // A second activate() of the same id joins the running one: it cannot fail
  // on the first one's providers, and so never rolls back a live instance.
  void it('a concurrent second activation joins the first one', async () => {
    let calls = 0;
    const { registry, directories } = makeRegistry(async (reg, dirs, ctx) => {
      calls += 1;
      contribute(reg, dirs, ctx);
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { close: async () => undefined };
    });

    await Promise.all([registry.activate(CHANNEL_ID), registry.activate(CHANNEL_ID)]);

    assert.equal(calls, 1, 'the plugin is activated once');
    assert.equal(registry.isActive(CHANNEL_ID), true);
    assert.equal(registry.channelTypeOwner(CHANNEL_TYPE), CHANNEL_ID);
    assert.deepEqual(directories.types(), [CHANNEL_TYPE]);
  });

  // Without the rollback the retry fails on its own leftover: "duplicate provider".
  void it('a retry starts clean and comes up', async () => {
    let attempt = 0;
    const { registry, directories } = makeRegistry(async (reg, dirs, ctx) => {
      attempt += 1;
      contribute(reg, dirs, ctx);
      if (attempt === 1) throw new Error('sentinel: first attempt');
      return { close: async () => undefined };
    });

    await assert.rejects(registry.activate(CHANNEL_ID), /sentinel: first attempt/);
    await registry.activate(CHANNEL_ID);

    assert.equal(registry.isActive(CHANNEL_ID), true);
    assert.equal(registry.channelTypeOwner(CHANNEL_TYPE), CHANNEL_ID);
    assert.deepEqual(directories.types(), [CHANNEL_TYPE]);
  });

  // A hanging activate() would hold every later activation of the id, which
  // joins the running one. It times out, is rolled back, and a late handle is
  // closed; the next activation starts clean.
  void it('a hanging activation times out, rolls back and frees the id', async () => {
    let attempt = 0;
    let releaseFirst: (() => void) | undefined;
    let lateClosed = false;
    const { registry, directories, disposed } = makeRegistry(async (reg, dirs, ctx) => {
      attempt += 1;
      if (attempt === 1) {
        contribute(reg, dirs, ctx);
        await new Promise<void>((resolve) => {
          releaseFirst = resolve;
        });
        return {
          close: async () => {
            lateClosed = true;
          },
        };
      }
      contribute(reg, dirs, ctx);
      return { close: async () => undefined };
    }, 30);

    await assert.rejects(registry.activate(CHANNEL_ID), /timed out after 30ms/);
    assert.equal(registry.isActive(CHANNEL_ID), false);
    assert.equal(registry.channelTypeOwner(CHANNEL_TYPE), undefined, 'the claim is released');
    assert.deepEqual(disposed.services, [CHANNEL_ID]);

    await registry.activate(CHANNEL_ID);
    assert.equal(registry.isActive(CHANNEL_ID), true);
    assert.deepEqual(directories.types(), [CHANNEL_TYPE]);

    releaseFirst?.();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(lateClosed, true, 'the late handle of the timed-out activation is closed');
    assert.equal(registry.isActive(CHANNEL_ID), true, 'the late handle does not replace the live one');
  });
});
