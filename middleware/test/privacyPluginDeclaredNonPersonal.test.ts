/**
 * ADR 0430 (#2588) — columns a plugin declares not personal
 * (`ToolRegistrationOptions.nonPersonalFields`) are a proposal on the
 * field-classification page: the declaration alone clears nothing, an
 * admin takes a plugin's declaration over in one step (fields rated
 * personal excluded), releases a personal field only with an explicit,
 * audited override, and a withdrawn declaration flags the earlier approval
 * instead of keeping or dropping it silently.
 */

import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import express from 'express';

import { NativeToolRegistry } from '@idaria/orchestrator';
import type { FieldObservation, ToolPIIField } from '@idaria/plugin-api';
import { nonPersonalFieldRule, parseNonPersonalFields } from '@idaria/plugin-privacy-shield/dist/nonPersonalFields.js';
import { buildDigest } from '@idaria/plugin-privacy-shield/dist/v4/digest.js';
import { createDatasetStore } from '@idaria/plugin-privacy-shield/dist/v4/datasetStore.js';
import { createShapeClassifier } from '@idaria/plugin-privacy-shield/dist/v4/shapeClassifier.js';

import { ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { InMemoryInstalledRegistry } from '../src/plugins/installedRegistry.js';
import type { PluginCatalog } from '../src/plugins/manifestLoader.js';
import {
  MAX_DECLARED_FIELDS,
  declarationLookupFrom,
  declaredColumns,
  type DeclaringToolEntry,
} from '../src/privacy/fieldClassification/declared.js';
import { candidateFingerprint } from '../src/privacy/fieldClassification/engine.js';
import { createFieldClassificationRoutes } from '../src/privacy/fieldClassification/routes.js';
import { InMemoryFieldClassificationStore } from '../src/privacy/fieldClassification/store.js';
import { createPluginContext } from './_helpers/kernelBuiltFactories.js';
import { signIn } from './_helpers/requestIdentity.js';

const GUARD_ID = '@idaria/plugin-privacy-shield';
const PLUGIN_ID = '@acme/crm-writer';
const OTHER_PLUGIN = '@acme/other';
const TOOL = 'crm_write';
const USER_ID = '7b1f4a52-1111-4222-8333-444455556666';
const CLEAN = { sampleCount: 12, identityHit: false, c1: 'clean', hitTypes: [] } as const;

interface Harness {
  readonly base: string;
  readonly registry: InMemoryInstalledRegistry;
  readonly store: InMemoryFieldClassificationStore;
  readonly audits: Array<Record<string, unknown>>;
  readonly tools: Map<string, DeclaringToolEntry>;
  close(): Promise<void>;
}

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

function declare(
  tools: Map<string, DeclaringToolEntry>,
  name: string,
  agentId: string | undefined,
  nonPersonalFields: readonly unknown[] | undefined,
  piiFields?: readonly ToolPIIField[],
): void {
  tools.set(name, {
    name,
    ...(agentId !== undefined ? { agentId } : {}),
    ...(nonPersonalFields !== undefined ? { nonPersonalFields } : {}),
    ...(piiFields !== undefined ? { piiFields } : {}),
  });
}

async function makeHarness(): Promise<Harness> {
  const registry = new InMemoryInstalledRegistry();
  await registry.register({
    id: GUARD_ID,
    installed_version: '0.16.0',
    installed_at: '2026-12-08T08:00:00.000Z',
    status: 'active',
    config: {},
  });
  const catalog = {
    get: (id: string) => (id === GUARD_ID ? { plugin: { provides: ['privacy.redact@1'] } } : undefined),
  } as unknown as PluginCatalog;
  const store = new InMemoryFieldClassificationStore();
  const audits: Array<Record<string, unknown>> = [];
  const tools = new Map<string, DeclaringToolEntry>();
  declare(tools, TOOL, PLUGIN_ID, ['status', 'code', 'next_step']);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    signIn(req, {
      sub: 'admin@example.com',
      uid: USER_ID,
      email: 'admin@example.com',
    });
    next();
  });
  app.use(
    '/fc',
    createFieldClassificationRoutes({
      store,
      installedRegistry: registry,
      catalog,
      serviceRegistry: { get: () => undefined },
      audit: {
        record: async (entry) => {
          audits.push(entry as unknown as Record<string, unknown>);
        },
      },
      recompute: async () => ({ computedAt: '2026-12-08T09:00:00.000Z', candidates: 0, observations: 0 }),
      declaringTools: {
        get: (name) => tools.get(name),
        listEntries: () => [...tools.values()],
      },
    }),
  );
  const server: Server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${String(port)}/fc`,
    registry,
    store,
    audits,
    tools,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function observation(fieldPath: string, toolName: string): FieldObservation {
  return {
    toolName,
    scope: '-',
    fieldPath,
    valueShape: 'text',
    seenCount: 3,
    firstSeenAt: '2026-12-08T08:00:00.000Z',
    lastSeenAt: '2026-12-08T08:30:00.000Z',
  };
}

/** A text column of a source without a model (`<tool>:-`). */
async function seed(fieldPath: string, toolName = TOOL): Promise<{ id: string; fingerprint: string }> {
  assert.ok(h);
  await h.store.upsertObservation(observation(fieldPath, toolName));
  const row = (await h.store.list()).find((c) => c.fieldPath === fieldPath && c.toolName === toolName)!;
  const fingerprint = candidateFingerprint({ scope: '-', relationModels: [], valueShape: 'text' });
  await h.store.saveClassification(row.id, {
    relationModels: [],
    relationInfoKnown: true,
    status: 'needs_clarification',
    reasons: [],
    fingerprint,
    sampleVerdict: CLEAN as never,
    computedAt: '2026-12-08T09:00:00.000Z',
  });
  return { id: row.id, fingerprint };
}

/** The schema-only verdict on the whole source: every column of it. */
async function sourceVerdict(verdict: 'personal' | 'non-personal', toolName = TOOL): Promise<void> {
  assert.ok(h);
  await h.store.saveModelVerdicts([
    { model: `${toolName}:-`, verdict, source: 'haiku', confidence: 0.9, reason: '', fieldsHash: '' },
  ]);
}

async function post(path: string, body?: unknown): Promise<Response> {
  assert.ok(h);
  return fetch(`${h.base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function json<T = Record<string, unknown>>(res: Response): Promise<T> {
  return (await res.json()) as T;
}

interface ListItem {
  id: string;
  overridable: boolean;
  fieldPath: string;
  status: string;
  declaredBy: string | null;
  reasons: Array<{ code: string; pluginId?: string }>;
}

async function items(): Promise<Map<string, ListItem>> {
  assert.ok(h);
  const body = await json<{ items: ListItem[] }>(await fetch(`${h.base}/`));
  return new Map(body.items.map((i) => [i.fieldPath, i]));
}

const npf = (): string => String(h?.registry.get(GUARD_ID)?.config['non_personal_fields'] ?? '');
const acceptPath = (pluginId: string): string => `/declared/${encodeURIComponent(pluginId)}/accept`;

interface PluginSummary {
  pluginId: string;
  open: number;
  openFields: Array<{ id: string; fieldPath: string }>;
  needsOverride: Array<{ id: string; status: string }>;
  needsReview: Array<{ id: string }>;
  covered: number;
  withdrawn: number;
  notSeenYet: number;
}

async function summaries(): Promise<PluginSummary[]> {
  assert.ok(h);
  return (await json<{ plugins: PluginSummary[] }>(await fetch(`${h.base}/declared`))).plugins;
}

/** What the page does: read the plugin's open fields, take exactly those over. */
async function acceptOpen(pluginId = PLUGIN_ID): Promise<Response> {
  const plugin = (await summaries()).find((p) => p.pluginId === pluginId);
  return post(acceptPath(pluginId), { ids: (plugin?.openFields ?? []).map((f) => f.id) });
}

/** What the Privacy Shield does with a CRM write result under `config`. */
function shieldSees(config: string): { code: string; status: string; digest: string } {
  const rule = nonPersonalFieldRule(parseNonPersonalFields(config).entries);
  const classify = createShapeClassifier(rule === undefined ? {} : { nonPersonal: rule });
  const store = createDatasetStore({ classify, buildDigest, turnId: 't-2588' });
  const rows = [
    { status: 'refused', code: 'crm_no_caller', next_step: 'ask_operator', contact: 'Jana Kowalczyk' },
    { status: 'done', code: 'crm_ok', next_step: 'none', contact: 'Ole Brandt' },
  ];
  const { datasetId, digest } = store.internToolResult(TOOL, rows);
  const fields = store.get(datasetId)!.schema.fields;
  const of = (p: string): string => fields.find((f) => f.path === p)!.classification;
  return { code: of('code'), status: of('status'), digest: JSON.stringify(digest) };
}

describe('ADR 0430 — declared columns are a proposal', () => {
  it('the declaration alone changes nothing: the setting stays empty and the shield masks', async () => {
    h = await makeHarness();
    await seed('code');
    await seed('contact');
    const list = await items();
    assert.equal(list.get('code')?.declaredBy, PLUGIN_ID);
    assert.ok(list.get('code')?.reasons.some((r) => r.code === 'plugin_declared' && r.pluginId === PLUGIN_ID));
    assert.equal(list.get('code')?.status, 'needs_clarification', 'the status stays the classifier’s');
    assert.equal(list.get('code')?.overridable, false);
    assert.equal(list.get('contact')?.declaredBy, null);
    assert.equal(npf(), '');
    const seen = shieldSees(npf());
    assert.equal(seen.code, 'sensitive-masked');
    assert.ok(!seen.digest.includes('crm_no_caller'));
  });

  it('a kernel tool (no plugin) and a deactivated plugin declare nothing', async () => {
    h = await makeHarness();
    declare(h.tools, 'kernel_tool', undefined, ['code']);
    await seed('code', 'kernel_tool');
    h.tools.delete(TOOL);
    await seed('status');
    const list = await json<{ items: ListItem[] }>(await fetch(`${h.base}/`));
    assert.ok(list.items.every((i) => i.declaredBy === null));
    const declared = await json<{ plugins: unknown[] }>(await fetch(`${h.base}/declared`));
    assert.deepEqual(declared.plugins, []);
    assert.equal((await post(acceptPath(PLUGIN_ID), { ids: [USER_ID] })).status, 404);
  });

  it('reads only plain column names, at most the limit, and never a column the tool lists as PII', () => {
    const columns = declaredColumns(
      ['status', ' code ', 'a:b', 'x/y', '[].z', 'p,q', '', 7, 'name', 'x'.repeat(201), 'ok\nno', 'bi\u202Edi', 'zw\u200Bsp'],
      [{ path: '[].name', idPath: '[].id' }],
    );
    assert.deepEqual([...columns].sort(), ['code', 'status']);
    const many = Array.from({ length: MAX_DECLARED_FIELDS + 5 }, (_, i) => `c${String(i)}`);
    assert.equal(declaredColumns(many).size, MAX_DECLARED_FIELDS);
  });
});

describe('ADR 0430 — taking a declaration over', () => {
  it('applies the open declared fields as one batch, skips personal ones, and the shield then reads them', async () => {
    h = await makeHarness();
    const code = await seed('code');
    const step = await seed('next_step');
    await seed('contact');
    // `status` of another source the classifier rates personal.
    declare(h.tools, 'crm_lookup', PLUGIN_ID, ['status']);
    await sourceVerdict('personal', 'crm_lookup');
    const personal = await seed('status', 'crm_lookup');

    const plugins = await summaries();
    assert.equal(plugins.length, 1);
    const plugin = plugins[0]!;
    assert.equal(plugin.pluginId, PLUGIN_ID);
    assert.equal(plugin.open, 2);
    assert.deepEqual(plugin.openFields.map((f) => f.fieldPath).sort(), ['code', 'next_step']);
    assert.deepEqual(plugin.needsOverride.map((f) => f.id), [personal.id]);
    assert.equal(plugin.notSeenYet, 1, '`status` of crm_write was never seen');

    const res = await post(acceptPath(PLUGIN_ID), { ids: [...plugin.openFields.map((f) => f.id), personal.id] });
    assert.equal(res.status, 200);
    const body = await json<{
      batchId: string;
      applied: Array<{ id: string; entry: string }>;
      skipped: Array<{ id: string; reason: string }>;
    }>(res);
    assert.deepEqual(body.applied.map((a) => a.entry).sort(), ['crm_write:-/code', 'crm_write:-/next_step']);
    assert.deepEqual(body.skipped, [{ id: personal.id, reason: 'personal' }]);
    assert.ok(!npf().includes('contact'), 'an undeclared column is never taken over');
    assert.ok(!npf().includes('crm_lookup'));

    const stored = await h.store.get(code.id);
    assert.equal(stored?.decision?.basis, 'plugin_declared');
    assert.equal(stored?.decision?.batchId, body.batchId);
    const audit = h.audits.find((a) => a['target'] === 'privacy-field:crm_write:-/code')!;
    assert.equal((audit['after'] as Record<string, unknown>)['basis'], 'plugin_declared');
    assert.equal((audit['after'] as Record<string, unknown>)['declaredBy'], PLUGIN_ID);
    assert.equal((audit['before'] as Record<string, unknown>)['status'], 'needs_clarification');

    const seen = shieldSees(npf());
    assert.equal(seen.code, 'safe-cleartext');
    assert.ok(seen.digest.includes('crm_no_caller'), 'the model reads its refusal code');
    assert.equal(seen.status, 'sensitive-masked', 'an undeclared column stays masked');
    assert.ok(!seen.digest.includes('Jana Kowalczyk'));

    // The take-over is a bulk batch: the latest one can be undone.
    const undo = await post(`/bulk/${body.batchId}/undo`);
    assert.equal(undo.status, 200);
    assert.equal(npf().trim(), '');
    assert.notEqual((await h.store.get(step.id))?.decision?.action, 'confirm');
  });

  it('leaves an admin’s reject standing and takes nothing of another plugin', async () => {
    h = await makeHarness();
    const code = await seed('code');
    declare(h.tools, 'other_write', OTHER_PLUGIN, ['code']);
    await seed('code', 'other_write');
    const reject = await post(`/${code.id}/decision`, { action: 'reject', fingerprint: code.fingerprint });
    assert.equal(reject.status, 200);
    assert.equal((await summaries()).find((p) => p.pluginId === PLUGIN_ID)?.open, 0);
    const other = (await summaries()).find((p) => p.pluginId === OTHER_PLUGIN)!;
    const body = await json<{ applied: unknown[]; skipped: Array<{ id: string; reason: string }> }>(
      await post(acceptPath(PLUGIN_ID), { ids: [code.id, other.openFields[0]!.id] }),
    );
    assert.deepEqual(body.applied, []);
    assert.deepEqual(body.skipped, [
      { id: code.id, reason: 'admin_decided' },
      { id: other.openFields[0]!.id, reason: 'not_declared' },
    ]);
    assert.equal(npf(), '');
  });

  it('applies only the fields the admin saw, and nothing the plugin declares after', async () => {
    h = await makeHarness();
    const code = await seed('code');
    const step = await seed('next_step');
    const res = await post(acceptPath(PLUGIN_ID), { ids: [code.id] });
    assert.deepEqual(
      (await json<{ applied: Array<{ id: string }> }>(res)).applied.map((a) => a.id),
      [code.id],
    );
    assert.equal(npf(), 'crm_write:-/code');
    assert.equal((await h.store.get(step.id))?.decision, null);
    // Withdrawn between the dialog and the click: not taken over.
    declare(h.tools, TOOL, PLUGIN_ID, ['code']);
    const late = await json<{ applied: unknown[]; skipped: Array<{ reason: string }> }>(
      await post(acceptPath(PLUGIN_ID), { ids: [step.id] }),
    );
    assert.deepEqual(late.applied, []);
    assert.deepEqual(late.skipped.map((s) => s.reason), ['not_declared']);
    assert.equal((await post(acceptPath(PLUGIN_ID), {})).status, 400, 'ids are required');
    assert.equal((await post(acceptPath(PLUGIN_ID), { ids: ['nope'] })).status, 400);
  });

  it('skips a name near-miss and a field an admin reverted; the page lists the near-miss for review', async () => {
    h = await makeHarness();
    const near = await seed('next_step');
    await h.store.saveClassification(near.id, {
      relationModels: [],
      relationInfoKnown: true,
      status: 'needs_clarification',
      reasons: [],
      fingerprint: near.fingerprint,
      sampleVerdict: { ...CLEAN, c1: 'near-miss' } as never,
      computedAt: '2026-12-08T09:00:00.000Z',
    });
    const code = await seed('code');
    await post(`/${code.id}/decision`, { action: 'confirm', fingerprint: code.fingerprint });
    await post(`/${code.id}/decision`, { action: 'revert', fingerprint: code.fingerprint });
    const plugin = (await summaries())[0]!;
    assert.deepEqual(plugin.needsReview.map((f) => f.id), [near.id]);
    assert.equal(plugin.open, 0);
    const body = await json<{ applied: unknown[]; skipped: Array<{ id: string; reason: string }> }>(
      await post(acceptPath(PLUGIN_ID), { ids: [near.id, code.id] }),
    );
    assert.deepEqual(body.applied, []);
    assert.deepEqual(
      body.skipped.map((s) => s.reason).sort(),
      ['admin_decided', 'detector_hit'],
    );
    assert.equal(npf().trim(), '');
  });

  it('refuses a malformed plugin id', async () => {
    h = await makeHarness();
    assert.equal((await post('/declared/%20bad%20/accept')).status, 400);
  });
});

describe('ADR 0430 — override of a personal rating', () => {
  it('a confirm on a personal field needs override: true; with it the field is released and audited', async () => {
    h = await makeHarness();
    await sourceVerdict('personal');
    const status = await seed('status');
    assert.equal((await items()).get('status')?.status, 'personal');
    assert.equal((await items()).get('status')?.overridable, true);

    const plain = await post(`/${status.id}/decision`, { action: 'confirm', fingerprint: status.fingerprint });
    assert.equal(plain.status, 409);
    assert.deepEqual(await json(plain), { error: 'action_not_allowed', status: 'personal', overridable: true });
    assert.equal(npf(), '');
    assert.equal(shieldSees(npf()).status, 'sensitive-masked');

    const res = await post(`/${status.id}/decision`, {
      action: 'confirm',
      fingerprint: status.fingerprint,
      override: true,
    });
    assert.equal(res.status, 200);
    const item = (await json<{ item: ListItem }>(res)).item;
    assert.equal(item.status, 'confirmed');
    assert.equal(item.reasons[0]?.code, 'operator_override');
    assert.equal(npf(), 'crm_write:-/status');
    assert.equal(shieldSees(npf()).status, 'safe-cleartext');

    const audit = h.audits.at(-1)!;
    assert.equal(audit['action'], 'privacy.field_override');
    assert.equal(audit['target'], 'privacy-field:crm_write:-/status');
    assert.deepEqual((audit['before'] as Record<string, unknown>)['reasons'], ['haiku_personal'], 'overlay codes are not overridden reasons');
    assert.equal((audit['after'] as Record<string, unknown>)['basis'], 'operator_override');
    assert.equal((await h.store.get(status.id))?.decision?.basis, 'operator_override');
    assert.ok(!JSON.stringify(h.audits).includes('refused'), 'no value in the audit');

    // The override stays reversible like every confirm.
    const revert = await post(`/${status.id}/decision`, { action: 'revert', fingerprint: status.fingerprint });
    assert.equal(revert.status, 200);
    assert.equal(npf().trim(), '');
  });

  it('a revoked auto-approval that is personal now takes the override too, and is listed for it', async () => {
    h = await makeHarness();
    await sourceVerdict('personal');
    const code = await seed('code');
    await h.store.saveDecision(
      code.id,
      { action: 'auto_revoke', fingerprint: code.fingerprint, byId: null, byEmail: null, at: '2026-12-08T09:00:00.000Z' },
      'auto_revoked',
    );
    const plugin = (await summaries())[0]!;
    assert.deepEqual(plugin.needsOverride, [
      { id: code.id, toolName: TOOL, scope: '-', fieldPath: 'code', status: 'auto_revoked' },
    ]);
    const plain = await post(`/${code.id}/decision`, { action: 'confirm', fingerprint: code.fingerprint });
    assert.equal(plain.status, 409);
    const res = await post(`/${code.id}/decision`, { action: 'confirm', fingerprint: code.fingerprint, override: true });
    assert.equal(res.status, 200);
    assert.equal(npf(), 'crm_write:-/code');
    assert.equal(h.audits.at(-1)?.['action'], 'privacy.field_override');
  });

  it('refuses override on a field that is not rated personal, and with another action', async () => {
    h = await makeHarness();
    const code = await seed('code');
    const res = await post(`/${code.id}/decision`, { action: 'confirm', fingerprint: code.fingerprint, override: true });
    assert.equal(res.status, 409);
    assert.equal((await json(res))['error'], 'override_not_applicable');
    const reject = await post(`/${code.id}/decision`, { action: 'reject', fingerprint: code.fingerprint, override: true });
    assert.equal(reject.status, 400);
    const falsy = await post(`/${code.id}/decision`, { action: 'confirm', fingerprint: code.fingerprint, override: false });
    assert.equal(falsy.status, 400, 'override is the literal true or absent');
    assert.equal(npf(), '');
  });
});

describe('ADR 0430 — a plugin update withdraws a declared column', () => {
  it('flags the approval for review instead of keeping or dropping it silently', async () => {
    h = await makeHarness();
    const code = await seed('code');
    assert.equal((await acceptOpen()).status, 200);
    assert.equal((await items()).get('code')?.status, 'confirmed');

    // The next plugin version declares `status` only.
    declare(h.tools, TOOL, PLUGIN_ID, ['status']);
    const flagged = (await items()).get('code')!;
    assert.equal(flagged.status, 'confirmed_conflict');
    assert.deepEqual(flagged.reasons[0], { code: 'declaration_withdrawn', pluginId: PLUGIN_ID });
    assert.equal(flagged.declaredBy, null);
    assert.equal(npf(), 'crm_write:-/code', 'the entry is not dropped silently');
    assert.equal((await summaries())[0]?.withdrawn, 1);

    // Deactivated plugin: it says nothing about its columns, no flag.
    const saved = h.tools.get(TOOL)!;
    h.tools.delete(TOOL);
    assert.equal((await items()).get('code')?.status, 'confirmed');
    h.tools.set(TOOL, saved);

    // The admin acknowledges: the approval is theirs from now on.
    const ack = await post(`/${code.id}/decision`, { action: 'confirm', fingerprint: code.fingerprint });
    assert.equal(ack.status, 200);
    assert.equal((await json<{ item: ListItem }>(ack)).item.status, 'confirmed');
    assert.equal((await h.store.get(code.id))?.decision?.basis ?? null, null);
    assert.equal(npf(), 'crm_write:-/code');
  });

  it('flags it also when the new version declares nothing at all', async () => {
    h = await makeHarness();
    await seed('code');
    await acceptOpen();
    declare(h.tools, TOOL, PLUGIN_ID, undefined);
    assert.equal((await items()).get('code')?.status, 'confirmed_conflict');
    const plugin = (await summaries()).find((p) => p.pluginId === PLUGIN_ID);
    assert.equal(plugin?.withdrawn, 1, 'the plugin stays listed while it has withdrawn fields');
    assert.equal((await post(acceptPath(PLUGIN_ID), { ids: [USER_ID] })).status, 404);
  });

  it('a newly declared column shows up as a new proposal', async () => {
    h = await makeHarness();
    declare(h.tools, TOOL, PLUGIN_ID, ['code']);
    await seed('operation');
    assert.equal((await items()).get('operation')?.declaredBy, null);
    declare(h.tools, TOOL, PLUGIN_ID, ['code', 'operation']);
    assert.equal((await items()).get('operation')?.declaredBy, PLUGIN_ID);
  });
});

describe('ADR 0430 — the declaration rides the tool registration', () => {
  type CtxOpts = Parameters<typeof createPluginContext>[0];
  it('ctx.tools.register and registerHandler carry nonPersonalFields to the registry, under the plugin', () => {
    const registry = new NativeToolRegistry();
    const catalog = {
      get: () => undefined,
      list: () => [],
      isBundledId: () => false,
    } as unknown as PluginCatalog;
    const ctx = createPluginContext({
      agentId: PLUGIN_ID,
      vault: { get: async () => undefined, listKeys: async () => [] } as unknown as CtxOpts['vault'],
      registry: { has: () => true, list: () => [], get: () => ({ config: {} }) } as unknown as CtxOpts['registry'],
      catalog,
      serviceRegistry: new ServiceRegistry(),
      nativeToolRegistry: registry,
      routeRegistry: { register: () => () => {}, disposeBySource: () => 0 } as unknown as CtxOpts['routeRegistry'],
      jobScheduler: { register: () => () => {}, stopForPlugin: () => {} } as unknown as CtxOpts['jobScheduler'],
      notificationRouter: {} as unknown as CtxOpts['notificationRouter'],
      uiRouteCatalog: {} as unknown as CtxOpts['uiRouteCatalog'],
      logger: () => {},
    });
    const spec = { name: TOOL, description: 'Write a CRM record.', input_schema: { type: 'object', properties: {} } };
    ctx.tools.register(spec as never, async () => '{}', {
      nonPersonalFields: ['status', 'code', 'name'],
      piiFields: [{ path: '[].name', idPath: '[].id' }],
    });
    ctx.tools.registerHandler('crm_memo', async () => '{}', { nonPersonalFields: ['operation'] });
    assert.deepEqual(registry.get(TOOL)?.nonPersonalFields, ['status', 'code', 'name']);
    const lookup = declarationLookupFrom(registry);
    assert.equal(lookup(TOOL)?.pluginId, PLUGIN_ID);
    assert.deepEqual([...(lookup(TOOL)?.fields ?? [])].sort(), ['code', 'status'], 'a PII column is never proposed');
    assert.deepEqual([...(lookup('crm_memo')?.fields ?? [])], ['operation']);
    // Frozen copy: the plugin cannot change what the operator reviews.
    const own = ['status'];
    ctx.tools.register({ ...spec, name: 'crm_other' } as never, async () => '{}', { nonPersonalFields: own });
    own.push('contact');
    assert.deepEqual(registry.get('crm_other')?.nonPersonalFields, ['status']);
    assert.ok(Object.isFrozen(registry.get('crm_other')?.nonPersonalFields));
  });
});
