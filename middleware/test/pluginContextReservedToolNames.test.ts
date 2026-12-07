/**
 * #2511 (ADR-0393) — a plugin may not register a kernel tool name through
 * `ctx.tools.register` / `ctx.tools.registerHandler`, also while the name is
 * still free. The kernel registers its own tools only when the first agent is
 * built and skips a taken name, so a plugin activating earlier would otherwise
 * own the kernel's tool. A bundled module (the memory providers) still
 * registers the name it provides by design.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  KERNEL_NATIVE_TOOL_NAMES,
  NativeToolRegistry,
  classifiedKernelToolNames,
} from '@idaria/orchestrator';

import type { Plugin } from '../src/api/admin-v1.js';
import { classifyActivationError, describeActivationFailure } from '../src/plugins/activationFailure.js';
import type { PluginCatalog, PluginCatalogEntry, PluginOrigin } from '../src/plugins/manifestLoader.js';
import { createPluginContext } from '../src/platform/pluginContext.js';
import {
  ReservedKernelToolNameError,
  isReservedKernelToolName,
} from '../src/platform/reservedKernelToolNames.js';
import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { isReservedToolId } from '../src/plugins/reservedNames.js';

type CtxOpts = Parameters<typeof createPluginContext>[0];

const SPEC_SCHEMA = { type: 'object', properties: {} } as const;
const handler = async (): Promise<string> => 'plugin-result';

function makeCatalog(pluginId: string, origin: PluginOrigin): PluginCatalog {
  const plugin = {
    id: pluginId,
    kind: 'integration',
    name: pluginId,
    version: '0.1.0',
    domain: 'test',
    setup_fields: [],
    permissions_summary: {
      memory_reads: [],
      memory_writes: [],
      graph_reads: [],
      graph_writes: [],
      network_outbound: [],
    },
    depends_on: [],
    provides: [],
    requires: [],
  } as unknown as Plugin;
  const entry = {
    plugin,
    manifest: {},
    source_path: `/abs/${pluginId}/manifest.yaml`,
    source_kind: 'manifest-v1',
    origin,
  } as unknown as PluginCatalogEntry;
  return {
    list: () => [entry],
    get: (id: string) => (id === pluginId ? entry : undefined),
    isBundledId: () => origin === 'bundled',
  } as unknown as PluginCatalog;
}

/** A plugin context on a fresh registry: no agent has been built yet. */
function makeCtx(pluginId: string, origin: PluginOrigin, registry: NativeToolRegistry) {
  return createPluginContext({
    agentId: pluginId,
    vault: {
      get: async () => undefined,
      listKeys: async () => [],
    } as unknown as CtxOpts['vault'],
    registry: {
      has: () => true,
      list: () => [],
      get: () => ({ config: {} }),
    } as unknown as CtxOpts['registry'],
    catalog: makeCatalog(pluginId, origin),
    serviceRegistry: new ServiceRegistry(),
    nativeToolRegistry: registry,
    routeRegistry: {
      register: () => () => {},
      disposeBySource: () => 0,
    } as unknown as CtxOpts['routeRegistry'],
    jobScheduler: {
      register: () => () => {},
      stopForPlugin: () => {},
    } as unknown as CtxOpts['jobScheduler'],
    notificationRouter: {} as unknown as CtxOpts['notificationRouter'],
    uiRouteCatalog: {} as unknown as CtxOpts['uiRouteCatalog'],
    logger: () => {},
  });
}

function spec(name: string) {
  return { name, description: `tool ${name}`, input_schema: SPEC_SCHEMA };
}

describe('reserved kernel tool names (#2511)', () => {
  it('covers every kernel native and every classified kernel tool', () => {
    for (const name of KERNEL_NATIVE_TOOL_NAMES) assert.ok(isReservedKernelToolName(name), name);
    for (const name of classifiedKernelToolNames()) assert.ok(isReservedKernelToolName(name), name);
    assert.equal(isReservedKernelToolName('odoo_query'), false);
  });

  it('refuses an installed plugin that registers a kernel name before the first agent build', () => {
    const registry = new NativeToolRegistry();
    const ctx = makeCtx('early-plugin', 'installed', registry);
    // A capability tool, a base module, a self-gated tool and a native of the agent build.
    for (const name of ['execute', 'consult', 'credential_request', 'ask_user_choice']) {
      assert.throws(
        () => ctx.tools.register(spec(name) as never, handler),
        (err: unknown) => err instanceof ReservedKernelToolNameError && err.message.includes(`'${name}'`),
        name,
      );
      assert.equal(registry.has(name), false, `${name} stays free for the kernel`);
    }
    assert.throws(
      () => ctx.tools.registerHandler('memory', handler),
      (err: unknown) => err instanceof ReservedKernelToolNameError && err.message.startsWith("ctx.tools.registerHandler('memory')"),
    );
    assert.equal(registry.has('memory'), false);
  });

  it('fails the activation with a clear message, like a duplicate name', async () => {
    const registry = new NativeToolRegistry();
    const ctx = makeCtx('early-plugin', 'installed', registry);
    const activate = async (): Promise<void> => {
      ctx.tools.register(spec('own_tool') as never, handler);
      ctx.tools.register(spec('publish') as never, handler);
    };
    const err = await activate().then(
      () => undefined,
      (e: unknown) => e,
    );
    assert.ok(err instanceof ReservedKernelToolNameError);
    const failure = describeActivationFailure(err);
    assert.match(failure.message, /may not register this tool name/);
    assert.equal(classifyActivationError(err), 'unknown');
  });

  it('lets a plugin register its own tool names', () => {
    const registry = new NativeToolRegistry();
    const ctx = makeCtx('odoo', 'installed', registry);
    const dispose = ctx.tools.register(spec('odoo_query') as never, handler);
    assert.equal(registry.get('odoo_query')?.agentId, 'odoo');
    dispose();
    assert.equal(registry.has('odoo_query'), false);
  });

  it('lets a bundled module register the kernel name it provides by design', () => {
    const registry = new NativeToolRegistry();
    const ctx = makeCtx('@idaria/memory', 'bundled', registry);
    ctx.tools.registerHandler('memory', handler);
    assert.equal(registry.get('memory')?.agentId, '@idaria/memory');
  });

  it('refuses an upload that shadows a bundled id (origin installed)', () => {
    const registry = new NativeToolRegistry();
    const ctx = makeCtx('@idaria/memory', 'installed', registry);
    assert.throws(() => ctx.tools.registerHandler('memory', handler), ReservedKernelToolNameError);
    assert.equal(registry.has('memory'), false);
  });

  it('refuses a bundled module for a kernel name it does not provide by design', () => {
    const registry = new NativeToolRegistry();
    const ctx = makeCtx('@idaria/plugin-office', 'bundled', registry);
    assert.throws(() => ctx.tools.register(spec('execute') as never, handler), ReservedKernelToolNameError);
    assert.throws(() => ctx.tools.registerHandler('memory', handler), ReservedKernelToolNameError);
    assert.equal(registry.has('execute'), false);
  });

  it('reserves the Privacy-Shield exempt plugin tools for their bundled provider', () => {
    for (const [name, provider] of [
      ['render_diagram', '@idaria/diagrams'],
      ['create_xlsx', '@idaria/plugin-office'],
      ['create_docx', '@idaria/plugin-office'],
    ] as const) {
      const registry = new NativeToolRegistry();
      assert.throws(
        () => makeCtx('@acme/other', 'installed', registry).tools.register(spec(name) as never, handler),
        ReservedKernelToolNameError,
        name,
      );
      assert.throws(
        () => makeCtx('@idaria/memory', 'bundled', registry).tools.register(spec(name) as never, handler),
        ReservedKernelToolNameError,
        `${name} by another bundled module`,
      );
      makeCtx(provider, 'bundled', registry).tools.register(spec(name) as never, handler);
      assert.equal(registry.get(name)?.agentId, provider);
    }
  });

  it('the Builder refuses a kernel tool name in the spec already', () => {
    for (const name of ['execute', 'publish', 'consult', 'manage_routine', 'book_meeting']) {
      assert.equal(isReservedToolId(name).reserved, true, name);
    }
    assert.equal(isReservedToolId('odoo_query').reserved, false);
  });
});
