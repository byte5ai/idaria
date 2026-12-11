/**
 * ADR 0424 — access scopes in builder specs: declared once, referenced by
 * tools and ui_routes, written to the manifest with the host floor that
 * enforces them, and enforced by the generated code (tools registered with
 * `accessScope`, pages guarded by the kernel's answer, neither registered on
 * a host without `ctx.accessScopes`).
 */
import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';

import express, { Router } from 'express';
import { parse as parseYaml } from 'yaml';

import { buildUiRouteArtifacts, ACCESS_SCOPES_MIN_CORE } from '../../src/plugins/builder/codegenUiRoute.js';
import { parseAgentSpec, validateSpecForCodegen, type AgentSpec } from '../../src/plugins/builder/agentSpec.js';
import { CodegenError, generate } from '../../src/plugins/builder/codegen.js';
import { slotsRegisteringUnscoped } from '../../src/plugins/builder/slotScopeLint.js';
import { listenLoopback } from '../_helpers/listenLoopback.js';

const SCOPE = {
  id: 'people.list',
  label: { en: 'People list', de: 'Personenliste' },
  reason: { en: 'Shows the people list.', de: 'Zeigt die Personenliste.' },
};

const baseSpec = {
  id: 'de.byte5.agent.test',
  name: 'Test Agent',
  description: 'Test agent description',
  category: 'productivity',
  domain: 'dev.test',
  playbook: {
    when_to_use: 'when testing',
    not_for: ['not used for unit tests'],
    example_prompts: ['test prompt 1', 'test prompt 2'],
  },
  network: { outbound: ['api.example.com'] },
  tools: [
    { id: 'list_people', description: 'List people', input: {}, access_scope: 'people.list' },
    { id: 'count_items', description: 'Count items', input: {} },
  ],
  permissions: { access_scopes: [SCOPE] },
} as const;

const scopedRoute = {
  id: 'people',
  path: '/people',
  tab_label: 'People',
  page_title: 'People',
  refresh_seconds: 60,
  render_mode: 'library' as const,
  ui_template: 'list-card' as const,
  interactive: false,
  data_binding: { source: 'tool' as const, tool_id: 'list_people' },
  item_template: { title: '${item.name}' },
  access_scope: 'people.list',
};

const openRoute = {
  ...scopedRoute,
  id: 'items',
  path: '/items',
  tab_label: 'Items',
  page_title: 'Items',
  data_binding: { source: 'tool' as const, tool_id: 'count_items' },
  access_scope: undefined,
};

function spec(extra: Record<string, unknown> = {}): AgentSpec {
  return parseAgentSpec({ ...baseSpec, ...extra });
}

function minimalSlots(): Record<string, string> {
  return {
    'client-impl': '// client stub\nreturn { async ping() {}, async dispose() {} } as unknown as Client;',
    'toolkit-impl': '// toolkit stub\nconst tools: ToolDescriptor<unknown, unknown>[] = [];\nreturn { tools, async close() {} };',
    'skill-prompt': '# Test Skill\nTest prompt body.',
  };
}

describe('ADR 0424 — access scopes in the builder spec', () => {
  it('accepts a declaration and references to it', () => {
    const s = spec({ ui_routes: [scopedRoute] });
    assert.deepEqual(s.permissions?.access_scopes?.map((x) => x.id), ['people.list']);
    assert.equal(s.tools[0]?.access_scope, 'people.list');
    assert.deepEqual(validateSpecForCodegen(s), []);
  });

  it('rejects an id outside the grammar', () => {
    assert.throws(() => spec({ permissions: { access_scopes: [{ ...SCOPE, id: 'People:List' }] } }));
    assert.throws(() => spec({ tools: [{ id: 'x_tool', description: 'x', input: {}, access_scope: 'Bad Scope' }] }));
  });

  it('reports an undeclared scope, a duplicate, and a page that shows a scoped tool without its scope', () => {
    const issues = validateSpecForCodegen(
      spec({
        permissions: { access_scopes: [SCOPE, SCOPE] },
        tools: [
          { id: 'list_people', description: 'List people', input: {}, access_scope: 'people.list' },
          { id: 'count_items', description: 'Count items', input: {}, access_scope: 'items.count' },
        ],
        ui_routes: [{ ...scopedRoute, access_scope: undefined }],
      }),
    ).map((issue) => issue.code);
    assert.ok(issues.includes('access_scope_duplicate'));
    assert.ok(issues.includes('access_scope_undeclared'));
    assert.ok(issues.includes('ui_route_access_scope_mismatch'));
  });
});

describe('ADR 0424 — generate() with access scopes', () => {
  it('writes the declaration and the enforcing host floor to the manifest', async () => {
    const files = await generate({ spec: spec({ ui_routes: [scopedRoute] }), slots: minimalSlots() });
    const manifest = parseYaml(files.get('manifest.yaml')!.toString('utf-8')) as {
      compat: { core: string };
      permissions: { access_scopes: unknown };
    };
    assert.deepEqual(manifest.permissions.access_scopes, [SCOPE]);
    assert.equal(manifest.compat.core, ACCESS_SCOPES_MIN_CORE);
  });

  it('maps each scoped tool to its scope in accessScopes.ts, from the spec', async () => {
    const files = await generate({ spec: spec(), slots: minimalSlots() });
    const text = files.get('accessScopes.ts')!.toString('utf-8');
    assert.ok(text.includes('"list_people": "people.list",'));
    assert.ok(!text.includes('count_items'));
  });

  it('leaves the map empty and the floor alone without scopes', async () => {
    const files = await generate({
      spec: parseAgentSpec({ ...baseSpec, tools: [{ id: 'count_items', description: 'Count items', input: {} }], permissions: undefined }),
      slots: minimalSlots(),
    });
    assert.ok(files.get('accessScopes.ts')!.toString('utf-8').includes('= {};'));
    const manifest = parseYaml(files.get('manifest.yaml')!.toString('utf-8')) as { permissions: Record<string, unknown> };
    assert.equal(manifest.permissions['access_scopes'], undefined);
  });

  it('registers a scoped page only behind ctx.accessScopes; an open page as before', async () => {
    const files = await generate({ spec: spec({ ui_routes: [scopedRoute, openRoute] }), slots: minimalSlots() });
    const plugin = files.get('plugin.ts')!.toString('utf-8');
    assert.ok(plugin.includes('const __uiRoute_people = ctx.accessScopes'));
    assert.ok(plugin.includes('__scopedPage(ctx.accessScopes, "people.list", "/people"'));
    assert.ok(plugin.includes('...(__uiRoute_people ? [__uiRoute_people] : []),'));
    assert.ok(plugin.includes("ctx.routes.register(__uiMountPath, __uiRoute_items, { auth: 'session' })"));
  });
});

describe('ADR 0424 — the generated page guard, executed', () => {
  type MakeGuard = (accessScopes: unknown) => (scope: string, path: string, page: Router) => Router;

  async function loadGuard(): Promise<{ make: MakeGuard; cleanup: () => void }> {
    const init = buildUiRouteArtifacts(spec({ ui_routes: [scopedRoute] }), {}).init;
    const start = init.indexOf('const __scopedPage = (');
    const end = init.indexOf('\n};', start) + 3;
    assert.ok(start >= 0 && end > start, 'the guard is in the generated init');
    const source = [
      "import { Router, Router as __ScopedRouter } from 'express';",
      'export function make(accessScopes: unknown) {',
      '  const ctx = { accessScopes } as { accessScopes?: { routeCallerHolds(req: unknown, scope: string): Promise<{ outcome: string }> } };',
      init.slice(start, end),
      '  return (scope: string, path: string, page: Router) => __scopedPage(ctx.accessScopes!, scope, path, page);',
      '}',
    ].join('\n');
    const dir = mkdtempSync(path.join(tmpdir(), 'scoped-page-'));
    const here = path.dirname(fileURLToPath(import.meta.url));
    symlinkSync(path.resolve(here, '../../node_modules'), path.join(dir, 'node_modules'));
    writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
    const file = path.join(dir, 'guard.ts');
    writeFileSync(file, source);
    const mod = (await import(pathToFileURL(file).href)) as { make: MakeGuard };
    return { make: mod.make, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
  }

  it('serves the page to a holder, refuses everyone else, fails closed on an error', async () => {
    const { make, cleanup } = await loadGuard();
    const asked: string[] = [];
    const accessScopes = {
      routeCallerHolds: async (req: { query: Record<string, string> }, scope: string) => {
        asked.push(scope);
        if (req.query['as'] === 'boom') throw new Error('kernel unavailable');
        return req.query['as'] === 'holder' ? { outcome: 'held', via: 'binding' } : { outcome: 'refused', reason: 'not_held' };
      },
    };
    const page = Router();
    page.get('/people', (_req, res) => void res.send('people-data'));
    page.get('/assets/x.js', (_req, res) => void res.send('asset'));
    const app = express();
    app.use('/p/agent', make(accessScopes)('people.list', '/people', page));
    const server = await listenLoopback(app);
    const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/p/agent`;
    try {
      const held = await fetch(`${base}/people?as=holder`);
      assert.equal(held.status, 200);
      assert.equal(await held.text(), 'people-data');
      for (const who of ['other', 'boom']) {
        const refused = await fetch(`${base}/people?as=${who}`);
        assert.equal(refused.status, 403, who);
        const body = await refused.text();
        assert.ok(body.includes('access.scope_required') && !body.includes('people.list') && !body.includes('people-data'));
      }
      assert.ok(asked.every((s) => s === 'people.list'));
      assert.equal((await fetch(`${base}/assets/x.js`)).status, 200, 'paths outside the page are not the guard\'s');
    } finally {
      server.close();
      cleanup();
    }
  });
});

describe('ADR 0424 — review follow-ups', () => {
  it('an external read can carry a scope: declared, in the map', async () => {
    const withRead = spec({
      external_reads: [
        { id: 'list_partners', description: 'Partners', service: 'odoo.client', method: 'execute', args: [], kwargs: {}, access_scope: 'people.list' },
      ],
    });
    assert.deepEqual(validateSpecForCodegen(withRead).filter((i) => i.code.startsWith('access_scope')), []);
    const undeclared = validateSpecForCodegen(
      spec({
        external_reads: [
          { id: 'list_partners', description: 'Partners', service: 'odoo.client', method: 'execute', args: [], kwargs: {}, access_scope: 'partners.list' },
        ],
      }),
    ).map((i) => i.code);
    assert.ok(undeclared.includes('access_scope_undeclared'));
  });

  it('a declaration the kernel would not read is refused (access_scope_invalid)', () => {
    const tooManyLocales = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`l${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`, 'x']));
    const issues = validateSpecForCodegen(
      spec({ permissions: { access_scopes: [{ ...SCOPE, label: tooManyLocales }] } }),
    ).map((i) => i.code);
    assert.ok(issues.includes('access_scope_invalid'), JSON.stringify(issues));
  });

  it('the generated page runner refuses a tool of another scope', async () => {
    const init = buildUiRouteArtifacts(spec({ ui_routes: [scopedRoute, openRoute] }), {}).init;
    const start = init.indexOf('const __runTool = async');
    const end = init.indexOf('\n};', init.indexOf('const __runToolFor')) + 3;
    const source = [
      'const toolkit = { tools: [',
      "  { id: 'list_people', run: async () => 'people' },",
      "  { id: 'count_items', run: async () => 'items' },",
      '] };',
      "const TOOL_ACCESS_SCOPES: Readonly<Record<string, string>> = { list_people: 'people.list' };",
      init.slice(start, end),
      'export { __runToolFor };',
    ].join('\n');
    const dir = mkdtempSync(path.join(tmpdir(), 'run-tool-'));
    try {
      writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
      const file = path.join(dir, 'runner.ts');
      writeFileSync(file, source);
      const { __runToolFor } = (await import(pathToFileURL(file).href)) as {
        __runToolFor: (scope: string | undefined) => (id: string) => Promise<unknown>;
      };
      assert.equal(await __runToolFor('people.list')('list_people'), 'people');
      assert.equal(await __runToolFor('people.list')('count_items'), 'items', 'an unscoped tool is fine on a scoped page');
      assert.equal(await __runToolFor(undefined)('count_items'), 'items');
      await assert.rejects(__runToolFor(undefined)('list_people'), /another access scope/);
      await assert.rejects(__runToolFor('other.scope')('list_people'), /another access scope/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('ADR 0424 — slots of a plugin with access scopes do not register tools or routes', () => {
  const REGISTERING = [
    "ctx.routes.register('/p/x', router);",
    "ctx?.tools.register(spec, handler);",
    "ctx.tools?.register(spec, handler);",
    "const c = ctx; c.tools.register(spec, handler);",
    "const r = c.routes; r.register('/p/x', router);",
    "const t = c.tools;\nt.register(spec, handler);",
    "ctx['routes'].register('/p/x', router);",
    'ctx[`tools`].register(spec, handler);',
    'const { tools } = ctx;',
    'const { routes: r } = ctx;',
    'const { register } = c.routes;',
    'mount(ctx.routes);',
    '// ctx.routes.register is not used here',
  ];
  const OPEN = [
    "const tools: ToolDescriptor<unknown, unknown>[] = [];\nreturn { tools, async close() {} };",
    'const names = toolkit.tools.map((t) => t.spec.name);',
    "const { log } = ctx;\nctx.uiRoutes.register({ routeId: 'x', path: '/x', title: 'X' });",
    "const key = await ctx.secrets.require('API_TOKEN');",
  ];

  it('flags each way to reach the tool or route registry from a slot', () => {
    for (const code of REGISTERING) {
      assert.deepEqual(slotsRegisteringUnscoped(spec(), { 'activate-body': code }), ['activate-body'], code);
    }
  });

  it('leaves ordinary slot code alone', () => {
    for (const code of OPEN) {
      assert.deepEqual(slotsRegisteringUnscoped(spec(), { 'activate-body': code }), [], code);
    }
  });

  it('applies only to a plugin that declares access scopes', () => {
    const unscoped = spec({ permissions: {}, tools: [{ id: 'count_items', description: 'Count items', input: {} }] });
    assert.deepEqual(slotsRegisteringUnscoped(unscoped, { 'activate-body': REGISTERING[0]! }), []);
  });

  it('generate() refuses the slot with a code and the slot key', async () => {
    const slots = { ...minimalSlots(), 'toolkit-impl': `${REGISTERING[1]!}\n${minimalSlots()['toolkit-impl']!}` };
    await assert.rejects(generate({ spec: spec(), slots }), (err: unknown) => {
      assert.ok(err instanceof CodegenError);
      assert.ok(
        err.issues.some((i) => i.code === 'spec_validation' && /slot_registers_unscoped: slot 'toolkit-impl'/.test(i.detail)),
        JSON.stringify(err.issues),
      );
      return true;
    });
  });
});
