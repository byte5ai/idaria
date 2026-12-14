import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ConfigSchema } from '../src/config.js';

import {
  ANY_FIELD_CLASS,
  EMPTY_LABEL_SET,
  MAX_PERSISTED_LABELS,
  UNKNOWN_READERS,
  readersOf,
  type DiscretionAuditEntry,
  type DiscretionPort,
  type IntegrationDeclaration,
  type LabelSet,
} from '@idaria/orchestrator';

import {
  AUDIT_ONLY_MARKER,
  channelEventLabels,
  chatContextKeyOf,
  growRunLabels,
  holdsUnreadable,
  readRunLabels,
  RunDiscretion,
  RunDiscretionRefusedError,
  storableRunLabels,
  UNREADABLE_RUN_LABELS,
  agentGrantedSystems,
  readAgentGrantedSystems,
} from '../src/conductor/runDiscretion.js';
import { runErrorFromThrow, actionRunError, runErrorCategory } from '../src/conductor/runError.js';
import { countUserData, purgeUserData, type UserDataCounts } from '../src/services/memoryPurgeUser.js';

// ADR 0438 — the discretion label set of a conductor run: stored form, growth,
// and the three egress checks (agent with its audit/enforce switch,
// integration, people). Fictional ids only.

const ANNA = '11111111-1111-4111-8111-111111111111';
const BEN = '22222222-2222-4222-8222-222222222222';

const SOURCE_ODOO: LabelSet = { labels: [{ kind: 'source', system: 'odoo', restricted: false }] };
const SOURCE_HR_RESTRICTED: LabelSet = { labels: [{ kind: 'source', system: 'personio', restricted: true }] };
const CLASSIFIED: LabelSet = { labels: [{ kind: 'classification', class: 'salary' }] };
const ROOM: LabelSet = {
  labels: [{ kind: 'context', key: 'teams:conv-1', readers: readersOf([ANNA]) }],
};
const SCOPED: LabelSet = { labels: [{ kind: 'access_scope', plugin: 'personio', scope: 'payroll' }] };

function fakePort(over: { declarations?: Record<string, IntegrationDeclaration>; effects?: Record<string, 'read' | 'write' | 'none' | 'unknown'>; auditThrows?: boolean } = {}) {
  const audits: DiscretionAuditEntry[] = [];
  const port: DiscretionPort = {
    declarationOf: async (system) => over.declarations?.[system],
    labelsOf: async () => new Map(),
    persistLabels: async () => undefined,
    toolEffectOf: (system, tool) => over.effects?.[`${system}/${tool}`] ?? 'unknown',
    audit: (entry) => {
      if (over.auditThrows) throw new Error('audit table gone');
      audits.push(entry);
    },
  };
  return { port, audits };
}

const REF = { runId: 'run-7', stepId: 'draft', agentSlug: 'belegbert' } as const;

describe('run labels — stored form (ADR 0438 §6)', () => {
  it('reads SQL NULL as no label record and anything else fails closed', () => {
    assert.equal(readRunLabels(null), null);
    assert.equal(readRunLabels(undefined), null);
    assert.deepEqual(readRunLabels([]), EMPTY_LABEL_SET);
    assert.deepEqual(readRunLabels(storableRunLabels(SOURCE_ODOO)), SOURCE_ODOO);
    for (const damaged of ['oops', { labels: [] }, [{ kind: 'source' }], 42]) {
      const read = readRunLabels(damaged);
      assert.ok(read && holdsUnreadable(read), JSON.stringify(damaged));
    }
  });

  it('writes a set beyond the stored bound as unreadable, so the row says what a reader will see', () => {
    const big: LabelSet = {
      labels: Array.from({ length: MAX_PERSISTED_LABELS + 1 }, (_, i) => ({ kind: 'source' as const, system: `sys-${i}`, restricted: false })),
    };
    const stored = storableRunLabels(big);
    assert.equal(stored.length, 1);
    assert.ok(holdsUnreadable(readRunLabels(stored)!));
    assert.equal(holdsUnreadable(SOURCE_ODOO), false);
    assert.ok(holdsUnreadable(UNREADABLE_RUN_LABELS));
  });

  it('only grows: an absent or empty addition keeps the set, a new label joins', () => {
    assert.equal(growRunLabels(SOURCE_ODOO, undefined), SOURCE_ODOO);
    assert.equal(growRunLabels(SOURCE_ODOO, EMPTY_LABEL_SET), SOURCE_ODOO);
    const grown = growRunLabels(SOURCE_ODOO, CLASSIFIED);
    assert.deepEqual(grown.labels.map((l) => l.kind).sort(), ['classification', 'source']);
    // Strictest wins on the same id.
    const stricter = growRunLabels(
      { labels: [{ kind: 'source', system: 'personio', restricted: false }] },
      SOURCE_HR_RESTRICTED,
    );
    assert.deepEqual(stricter.labels, [{ kind: 'source', system: 'personio', restricted: true }]);
  });

  it('labels a channel event with the chat key and readers; without a chat it is unreadable', () => {
    assert.equal(chatContextKeyOf('teams', 'conv-1'), 'teams:conv-1');
    const labelled = channelEventLabels('teams', 'conv-1', readersOf([BEN, ANNA]));
    assert.deepEqual(labelled.labels, [{ kind: 'context', key: 'teams:conv-1', readers: readersOf([ANNA, BEN]) }]);
    assert.ok(holdsUnreadable(channelEventLabels('teams', undefined, readersOf([ANNA]))));
  });
});

describe('agent egress switch (owner decision 2c)', () => {
  it('#2889 — defaults to enforce; the config accepts audit or enforce and refuses anything else at start', () => {
    assert.equal(new RunDiscretion().agentEgressMode, 'enforce');
    const mode = ConfigSchema.shape.CONDUCTOR_AGENT_EGRESS_MODE;
    assert.equal(mode.parse(undefined), 'enforce');
    assert.equal(mode.parse('audit'), 'audit');
    assert.equal(mode.parse('enforce'), 'enforce');
    for (const raw of ['', 'ENFORCE', 'on', 'true']) assert.equal(mode.safeParse(raw).success, false);
  });
});

describe('agentGrantedSystems', () => {
  it('names enabled plugins, base modules and each MCP server with a tool grant', () => {
    const systems = agentGrantedSystems({
      plugins: [
        { pluginId: 'erp-reader', enabled: true },
        { pluginId: 'crm-reader', enabled: false },
      ],
      toolGrants: [
        { toolKind: 'mcp', mcpServerId: 'srv-1' },
        { toolKind: 'mcp', mcpServerId: 'srv-1' },
        { toolKind: 'mcp', mcpServerId: null },
        { toolKind: 'native', mcpServerId: 'srv-2' },
      ],
      baseModules: ['memory-plugin'],
    });
    assert.deepEqual([...systems].sort(), ['erp-reader', 'mcp:srv-1', 'memory-plugin']);
  });

  it('keeps the known plugin and base-module grants when only the MCP grant read fails', async () => {
    const logged: string[] = [];
    const systems = await readAgentGrantedSystems({
      plugins: [{ pluginId: 'erp-reader', enabled: true }],
      readToolGrants: () => Promise.reject(new Error('db down')),
      baseModules: ['memory-plugin'],
      log: (m) => logged.push(m),
    });
    // MCP servers fail closed; what is known without the read stays granted.
    assert.deepEqual([...systems].sort(), ['erp-reader', 'memory-plugin']);
    assert.equal(logged.length, 1);
  });
});

describe('RunDiscretion.checkAgentStep (ADR 0438 §3)', () => {
  it('passes an empty set without asking anything', async () => {
    const { port, audits } = fakePort();
    let asked = false;
    const rd = new RunDiscretion({ port, agentEgressMode: 'enforce', grantedSystemsOf: () => { asked = true; return new Set(); } });
    assert.deepEqual(await rd.checkAgentStep(EMPTY_LABEL_SET, REF), { verdict: 'allowed', violations: [] });
    assert.equal(asked, false);
    assert.deepEqual(audits, []);
  });

  it('allows a source the agent holds a grant for, without an audit row', async () => {
    const { port, audits } = fakePort();
    const rd = new RunDiscretion({ port, agentEgressMode: 'enforce', grantedSystemsOf: async () => new Set(['odoo']) });
    assert.equal((await rd.checkAgentStep(SOURCE_ODOO, REF)).verdict, 'allowed');
    assert.deepEqual(audits, []);
  });

  it('does not ask the context label or readers at the agent egress (they are asked where the answer leaves)', async () => {
    const { port } = fakePort();
    const rd = new RunDiscretion({ port, agentEgressMode: 'enforce', grantedSystemsOf: () => new Set() });
    assert.equal((await rd.checkAgentStep(ROOM, REF)).verdict, 'allowed');
  });

  it('#2890 — audits an allowed flow that crosses a context, with no violations', async () => {
    const { port, audits } = fakePort();
    const rd = new RunDiscretion({ port, agentEgressMode: 'enforce', grantedSystemsOf: () => new Set(['odoo']) });
    assert.equal((await rd.checkAgentStep(growRunLabels(SOURCE_ODOO, ROOM), REF)).verdict, 'allowed');
    assert.equal(audits.length, 1);
    const row = audits[0]!;
    assert.equal(row.egress, 'agent');
    assert.equal(row.target, 'belegbert');
    assert.equal(row.allowed, true);
    assert.deepEqual(row.violations, []);
  });

  it('enforce: refuses a source without a grant and a classification, auditing label ids only', async () => {
    const { port, audits } = fakePort();
    const rd = new RunDiscretion({ port, agentEgressMode: 'enforce', grantedSystemsOf: () => new Set(['odoo']) });
    const verdict = await rd.checkAgentStep(growRunLabels(SOURCE_HR_RESTRICTED, CLASSIFIED), REF);
    assert.equal(verdict.verdict, 'refused');
    assert.deepEqual([...verdict.violations].sort(), [
      'classification:salary:classification_not_accepted',
      'source:personio:agent_lacks_grant',
    ]);
    assert.equal(audits.length, 1);
    const row = audits[0]!;
    assert.equal(row.egress, 'agent');
    assert.equal(row.target, 'belegbert');
    assert.equal(row.runId, 'run-7');
    assert.equal(row.stepId, 'draft');
    assert.equal(row.allowed, false);
    assert.deepEqual([...row.labels].sort(), ['classification:salary', 'source:personio']);
    assert.ok(!row.violations.includes(AUDIT_ONLY_MARKER));
  });

  it('audit: the same refusal lets the step run and records the audit-only marker', async () => {
    const { port, audits } = fakePort();
    const rd = new RunDiscretion({ port, agentEgressMode: 'audit', grantedSystemsOf: () => new Set() });
    const verdict = await rd.checkAgentStep(SOURCE_HR_RESTRICTED, REF);
    assert.equal(verdict.verdict, 'audit_only');
    assert.deepEqual(verdict.violations, ['source:personio:agent_lacks_grant']);
    assert.ok(!verdict.violations.includes(AUDIT_ONLY_MARKER), 'the marker is for the audit row only');
    assert.equal(audits.length, 1);
    assert.deepEqual(audits[0]!.violations, ['source:personio:agent_lacks_grant', AUDIT_ONLY_MARKER]);
  });

  it('refuses an unreadable set even when every source is granted', async () => {
    const { port } = fakePort();
    const rd = new RunDiscretion({ port, agentEgressMode: 'enforce', grantedSystemsOf: () => new Set(['odoo']) });
    const verdict = await rd.checkAgentStep(growRunLabels(SOURCE_ODOO, UNREADABLE_RUN_LABELS), REF);
    assert.equal(verdict.verdict, 'refused');
    assert.deepEqual(verdict.violations, ['context:unreadable:unreadable']);
  });

  it('fails closed without a grant lookup or with a failing one', async () => {
    const logs: string[] = [];
    const none = new RunDiscretion({ agentEgressMode: 'enforce' });
    assert.equal((await none.checkAgentStep(SOURCE_ODOO, REF)).verdict, 'refused');
    const failing = new RunDiscretion({
      agentEgressMode: 'enforce',
      grantedSystemsOf: async () => { throw new Error('registry down'); },
      log: (m) => logs.push(m),
    });
    assert.equal((await failing.checkAgentStep(SOURCE_ODOO, REF)).verdict, 'refused');
    assert.ok(logs.some((l) => l.includes('none assumed')));
  });

  it('a throwing audit never breaks the decision', async () => {
    const { port } = fakePort({ auditThrows: true });
    const logs: string[] = [];
    const rd = new RunDiscretion({ port, agentEgressMode: 'enforce', log: (m) => logs.push(m) });
    assert.equal((await rd.checkAgentStep(SOURCE_ODOO, REF)).verdict, 'refused');
    assert.ok(logs.some((l) => l.includes('audit failed')));
  });
});

describe('RunDiscretion.checkIntegration (ADR 0438 §3)', () => {
  const CRM_DECLARED: IntegrationDeclaration = {
    sensitivity: 'internal',
    readership: { readers: readersOf([ANNA]), acceptsSystems: [], acceptsClassifications: [] },
  };

  it('passes an empty set', async () => {
    const rd = new RunDiscretion();
    assert.deepEqual(await rd.checkIntegration(EMPTY_LABEL_SET, { system: 'crm', effect: 'write', declared: true }, REF), { allowed: true });
  });

  it('does not check a read or a side-effect-free tool, except for scope labels', async () => {
    const rd = new RunDiscretion();
    const labels = growRunLabels(SOURCE_HR_RESTRICTED, ROOM);
    for (const effect of ['read', 'none'] as const) {
      assert.equal((await rd.checkIntegration(labels, { system: 'crm', effect, declared: true }, REF)).allowed, true);
    }
    // ADR 0424 §10 — a scope label leaves with a read too.
    const scoped = await rd.checkIntegration(growRunLabels(labels, SCOPED), { system: 'crm', effect: 'read', declared: true }, REF);
    assert.equal(scoped.allowed, false);
  });

  it('refuses a write of a restricted source into an undeclared integration and audits it', async () => {
    const { port, audits } = fakePort();
    const rd = new RunDiscretion({ port });
    const decision = await rd.checkIntegration(SOURCE_HR_RESTRICTED, { system: 'crm', effect: 'write', declared: true }, REF);
    assert.equal(decision.allowed, false);
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.egress, 'integration');
    assert.equal(audits[0]!.target, 'crm');
    assert.deepEqual(audits[0]!.violations, ['source:personio:integration_undeclared']);
  });

  it('treats an unknown effect like a write', async () => {
    const rd = new RunDiscretion();
    const decision = await rd.checkIntegration(SOURCE_HR_RESTRICTED, { system: 'crm', effect: 'unknown', declared: true }, REF);
    assert.equal(decision.allowed, false);
  });

  it('uses the administrator declaration for a declared integration and ignores it for an undeclared one', async () => {
    const { port } = fakePort({ declarations: { crm: CRM_DECLARED } });
    const rd = new RunDiscretion({ port });
    // Readers of the CRM ⊆ readers of the room: allowed.
    assert.equal((await rd.checkIntegration(ROOM, { system: 'crm', effect: 'write', declared: true }, REF)).allowed, true);
    // `webhook.post` style: never declared, even when a declaration exists under the name.
    assert.equal((await rd.checkIntegration(ROOM, { system: 'crm', effect: 'write', declared: false }, REF)).allowed, false);
  });

  it('audits an allowed flow that crosses a context', async () => {
    const { port, audits } = fakePort({ declarations: { crm: CRM_DECLARED } });
    const rd = new RunDiscretion({ port });
    await rd.checkIntegration(ROOM, { system: 'crm', effect: 'write', declared: true }, REF);
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.allowed, true);
    assert.deepEqual(audits[0]!.labels, ['context:teams:conv-1']);
  });

  it('a source written back into its own system passes', async () => {
    const rd = new RunDiscretion();
    assert.equal((await rd.checkIntegration(SOURCE_HR_RESTRICTED, { system: 'personio', effect: 'write', declared: true }, REF)).allowed, true);
  });
});

describe('RunDiscretion — tool effect and result labels (ADR 0438 §2)', () => {
  it('reads the declared tool effect, unknown without port or when it throws', () => {
    const { port } = fakePort({ effects: { 'crm/crm_update': 'write' } });
    assert.equal(new RunDiscretion({ port }).toolEffectOf('crm', 'crm_update'), 'write');
    assert.equal(new RunDiscretion().toolEffectOf('crm', 'crm_update'), 'unknown');
    const throwing = { ...port, toolEffectOf: () => { throw new Error('x'); } };
    assert.equal(new RunDiscretion({ port: throwing }).toolEffectOf('crm', 'crm_update'), 'unknown');
  });

  it('labels an action result with its source system, restricted per the declaration', async () => {
    const { port } = fakePort({
      declarations: {
        personio: { sensitivity: 'restricted', readership: { readers: UNKNOWN_READERS, acceptsSystems: [], acceptsClassifications: [] } },
      },
    });
    const rd = new RunDiscretion({ port });
    assert.deepEqual(await rd.actionResultLabels('personio'), SOURCE_HR_RESTRICTED);
    assert.deepEqual(await rd.actionResultLabels('odoo'), SOURCE_ODOO);
    const failing = new RunDiscretion({ port: { ...port, declarationOf: async () => { throw new Error('db'); } } });
    assert.deepEqual(await failing.actionResultLabels('odoo'), SOURCE_ODOO);
  });
});

/** Every `.ts` file under `dir`, build output and dependencies left out. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'dist') return [];
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

describe('#2888 — scoped tools in workflows need the access_scope label (CON-30)', () => {
  it('no wiring opens scoped tools in workflows while an action result carries no access_scope label', async () => {
    const kernel = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    // The option's own declaration and its read are not wiring; anything else naming it is.
    const wiring = sourceFiles(path.join(kernel, 'src')).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => /scopedToolsInWorkflows/.test(line))
        .filter((line) => !/scopedToolsInWorkflows\?: boolean;|this\.deps\.scopedToolsInWorkflows !== true/.test(line))
        .map((line) => `${path.relative(kernel, file)}: ${line.trim()}`),
    );
    const labels = await new RunDiscretion().actionResultLabels('personio');
    const carriesScope = labels.labels.some((label) => label.kind === 'access_scope');
    assert.ok(
      wiring.length === 0 || carriesScope,
      `scopedToolsInWorkflows is wired (${wiring.join('; ')}) but an action step's result carries no access_scope label: ` +
        'plumb the registered scope into actionResultLabels first (CON-30, #2888)',
    );
  });
});

describe('RunDiscretion — people egress (ADR 0438 §5)', () => {
  it('peopleTarget: field rights from the lookup; none without it or when it fails', async () => {
    const logs: string[] = [];
    const ok = new RunDiscretion({ fieldClassesOf: async () => ANY_FIELD_CLASS });
    assert.equal((await ok.peopleTarget(readersOf([ANNA]))).fieldClasses, ANY_FIELD_CLASS);
    const none = await new RunDiscretion().peopleTarget(readersOf([ANNA]), { contextKey: 'teams:conv-1' });
    assert.equal(none.fieldClasses?.kind, 'only');
    assert.equal(none.contextKey, 'teams:conv-1');
    const failing = new RunDiscretion({ fieldClassesOf: async () => { throw new Error('grants'); }, log: (m) => logs.push(m) });
    assert.equal((await failing.peopleTarget(readersOf([ANNA]))).fieldClasses?.kind, 'only');
    assert.ok(logs.some((l) => l.includes('none assumed')));
  });

  it('allows the readers of a context label and the context itself', async () => {
    const { port, audits } = fakePort();
    const rd = new RunDiscretion({ port });
    assert.equal(rd.checkPeople(ROOM, { readers: readersOf([ANNA]) }, REF).allowed, true);
    assert.equal(rd.checkPeople(ROOM, { contextKey: 'teams:conv-1', readers: readersOf([ANNA, BEN]) }, REF).allowed, true);
    // The first flow crossed a context (no key): audited although allowed.
    assert.equal(audits.length, 1);
    assert.equal(audits[0]!.allowed, true);
    assert.equal(audits[0]!.target, 'holders');
  });

  it('refuses a reader outside the label, unknown readers, a classification without the right, a scope not held', async () => {
    const { port, audits } = fakePort();
    const rd = new RunDiscretion({ port });
    assert.equal(rd.checkPeople(ROOM, { contextKey: 'teams:other', readers: readersOf([ANNA, BEN]) }, REF).allowed, false);
    assert.equal(rd.checkPeople(ROOM, { readers: UNKNOWN_READERS }, REF).allowed, false);
    assert.equal(rd.checkPeople(CLASSIFIED, { readers: readersOf([ANNA]) }, REF).allowed, false);
    assert.equal(rd.checkPeople(CLASSIFIED, { readers: readersOf([ANNA]), fieldClasses: ANY_FIELD_CLASS }, REF).allowed, true);
    assert.equal(rd.checkPeople(SCOPED, { readers: readersOf([ANNA]) }, REF).allowed, false);
    assert.equal(
      rd.checkPeople(SCOPED, { readers: readersOf([ANNA]), accessScopes: { held: new Set(['scope:personio:payroll']) } }, REF).allowed,
      true,
    );
    const refused = audits.filter((a) => !a.allowed);
    assert.equal(refused.length, 4);
    assert.ok(refused.every((a) => a.egress === 'people' && a.runId === 'run-7'));
    assert.equal(refused[0]!.target, 'teams:other');
  });

  it('a plain source label does not stop people (the audience floor decided at the read)', () => {
    assert.equal(new RunDiscretion().checkPeople(SOURCE_HR_RESTRICTED, { readers: UNKNOWN_READERS }, REF).allowed, true);
  });
});

describe('RunDiscretionRefusedError → discretion_refused (runError)', () => {
  it('types the refusal with egress, target and violations, never content', () => {
    const err = new RunDiscretionRefusedError('integration', 'crm', ['source:personio:integration_undeclared']);
    assert.match(err.message, /integration 'crm'/);
    const cause = runErrorFromThrow(err, { stepKind: 'action', ref: 'crm_update' });
    assert.equal(cause.code, 'discretion_refused');
    assert.equal(runErrorCategory('discretion_refused'), 'refused');
    assert.deepEqual(cause.detail, {
      stepKind: 'action',
      ref: 'crm_update',
      egress: 'integration',
      target: 'crm',
      violations: ['source:personio:integration_undeclared'],
    });
    // The action classifier keeps the discretion code too (ADR 0419 path).
    assert.equal(actionRunError(err, 'plugin').code, 'discretion_refused');
    assert.equal(actionRunError(err, 'mcp').code, 'discretion_refused');
  });

  it('reads the refusal by name (a second copy of the class still counts), dropping non-string violations', () => {
    const foreign = Object.assign(new Error('x'), { name: 'RunDiscretionRefusedError', egress: 'agent', target: 'belegbert', violations: ['a', 7] });
    const cause = runErrorFromThrow(foreign);
    assert.equal(cause.code, 'discretion_refused');
    assert.deepEqual(cause.detail?.violations, ['a']);
  });
});

describe('user purge reaches the stored run labels (ADR 0438 §6, ADR 0186)', () => {
  it('counts and purges the rows naming the person, only when the layer is wired', async () => {
    const calls: string[] = [];
    const workflowLabels = {
      count: async (id: string) => { calls.push(`count:${id}`); return 3; },
      purge: async (id: string) => { calls.push(`purge:${id}`); return 3; },
    };
    assert.equal((await countUserData({ workflowLabels }, ANNA)).workflowLabels, 3);
    const deleted: UserDataCounts = { datasets: 0, processes: 0, identity: 0 };
    await purgeUserData({ workflowLabels }, ANNA, deleted);
    assert.equal(deleted.workflowLabels, 3);
    assert.deepEqual(calls, [`count:${ANNA}`, `purge:${ANNA}`]);
    assert.equal('workflowLabels' in (await countUserData({}, ANNA)), false);
    const untouched: UserDataCounts = { datasets: 0, processes: 0, identity: 0 };
    await purgeUserData({}, ANNA, untouched);
    assert.equal(untouched.workflowLabels, undefined);
  });
});

describe('storableRunLabels — stored as strictly as it reads back', () => {
  it('stores a set whose readers or key exceed the parse bounds as unreadable', () => {
    const manyReaders: LabelSet = {
      labels: [{ kind: 'context', key: 'teams:conv-1', readers: readersOf(Array.from({ length: 1_025 }, (_, i) => `user-${String(i)}`)) }],
    };
    assert.deepEqual(storableRunLabels(manyReaders), storableRunLabels(UNREADABLE_RUN_LABELS));
    const longKey: LabelSet = { labels: [{ kind: 'context', key: `teams:${'x'.repeat(600)}`, readers: readersOf([ANNA]) }] };
    assert.deepEqual(storableRunLabels(longKey), storableRunLabels(UNREADABLE_RUN_LABELS));
  });

  it('keeps a set at the bounds as it is, and an unreadable set unreadable', () => {
    const atBound: LabelSet = {
      labels: [{ kind: 'context', key: 'teams:conv-1', readers: readersOf(Array.from({ length: 1_024 }, (_, i) => `user-${String(i)}`)) }],
    };
    assert.deepEqual(readRunLabels(storableRunLabels(atBound)), atBound);
    const mixed = growRunLabels(SOURCE_ODOO, UNREADABLE_RUN_LABELS);
    assert.deepEqual(readRunLabels(storableRunLabels(mixed)), mixed);
  });
});
