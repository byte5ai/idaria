/**
 * ADR-0416 — `directoryPeople@1`: a plugin confirms mail addresses against the
 * synced directory. Mail first, the UPN only for an address no person has as
 * mail; one active person or a typed reason; the directory that cannot answer
 * says why; a bounded number of distinct addresses per plugin and day; a
 * frozen facade per caller (ADR-0408), declared in the manifest.
 */
import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import {
  DIRECTORY_PEOPLE_SERVICE_NAME,
  ServiceNotDeclaredError,
  type DirectoryPeopleService,
  type DirectoryResolveResult,
} from '@idaria/plugin-api';
import type { DirectorySourceKind } from '@idaria/channel-sdk';
import { kernelTurnIdentity, scopeWithIdentity } from '@idaria/orchestrator';

import type { Plugin } from '../src/api/admin-v1.js';
import {
  createDirectoryPeopleService,
  directoryPeopleService,
  normaliseAddress,
  type DirectoryPeopleReader,
  type DirectoryPeopleServiceDeps,
} from '../src/directory/directoryPeopleService.js';
import { InMemoryDirectoryResolveQuota, readDailyLimit } from '../src/directory/directoryResolveQuota.js';
import type { DirectoryPerson, DirectorySyncState } from '../src/directory/directoryStore.js';
import { addsDirectory, updateConfirmationReasons } from '../src/plugins/archetypeUpdateConfirmation.js';
import { adaptManifestV1, type PluginCatalog, type PluginCatalogEntry } from '../src/plugins/manifestLoader.js';
import { type CreatePluginContextOptions } from '../src/platform/pluginContext.js';
import { KERNEL_SERVICE_CALLER, ServiceRegistry } from '../src/platform/serviceRegistry.js';
import { openAgentTurn } from './_helpers/kernelBootHandles.js';
import { createPluginContext } from './_helpers/kernelBuiltFactories.js';

const TENANT = '11111111-2222-4333-8444-555555555555';
const PLUGIN = '@acme/integration-expenses';
const SYNCED = new Date('2026-12-08T06:00:00.000Z');

let seq = 0;
function person(fields: Partial<DirectoryPerson> & { displayName: string }): DirectoryPerson {
  seq += 1;
  return {
    id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    source: 'entra',
    tenantId: TENANT,
    externalId: `aaaaaaaa-0000-4000-8000-${String(seq).padStart(12, '0')}`,
    upn: null,
    mail: null,
    accountEnabled: true,
    status: 'active',
    firstSeenAt: SYNCED,
    syncedAt: SYNCED,
    deprovisionedAt: null,
    ...fields,
  };
}

/** A store over a fixed list, matching like the SQL does (lowercased mail/upn). */
function reader(
  people: readonly DirectoryPerson[],
  sync: Partial<DirectorySyncState> | null = { lastCompletedAt: SYNCED },
): DirectoryPeopleReader & { calls: string[][]; people: readonly DirectoryPerson[] } {
  const calls: string[][] = [];
  return {
    calls,
    people,
    findActiveByObjectId: async (externalId) =>
      people.find((p) => p.externalId === externalId && p.status === 'active') ?? null,
    findByAddresses: async (_source, tenants, addresses) => {
      calls.push([...addresses]);
      return people.filter(
        (p) =>
          tenants.map((t) => t.toLowerCase()).includes(p.tenantId.toLowerCase()) &&
          ((p.mail !== null && addresses.includes(p.mail.toLowerCase())) ||
            (p.upn !== null && addresses.includes(p.upn.toLowerCase()))),
      );
    },
    getSyncState: async (source: DirectorySourceKind, tenantId: string) =>
      sync === null
        ? null
        : {
            source,
            tenantId,
            deltaCursor: null,
            lastStartedAt: null,
            lastCompletedAt: null,
            lastFullAt: null,
            lastError: null,
            ...sync,
          },
  };
}

function deps(store: DirectoryPeopleReader | undefined, over: Partial<DirectoryPeopleServiceDeps> = {}) {
  const lines: string[] = [];
  const d: DirectoryPeopleServiceDeps = {
    store: () => store,
    sources: () => [{ source: 'entra', tenantId: TENANT }],
    declaresResolve: (id) => id === PLUGIN,
    turnPersonKey: () => undefined,
    log: (m) => lines.push(m),
    ...over,
  };
  return { d, lines };
}

function answered(result: DirectoryResolveResult) {
  assert.equal(result.outcome, 'answered', JSON.stringify(result));
  return result as Extract<DirectoryResolveResult, { outcome: 'answered' }>;
}

function unavailableCode(result: DirectoryResolveResult): string {
  assert.equal(result.outcome, 'unavailable', JSON.stringify(result));
  return (result as Extract<DirectoryResolveResult, { outcome: 'unavailable' }>).code;
}

describe('ADR-0416 · resolveByEmail matching', () => {
  const paula = person({ displayName: 'Paula', mail: 'Paula.Meier@contoso.com', upn: 'pm@contoso.com' });
  const upnOnly = person({ displayName: 'Robo', upn: 'robo@contoso.com' });
  const left = person({ displayName: 'Lena', mail: 'lena@contoso.com', status: 'deprovisioned' });
  const disabled = person({ displayName: 'Dirk', mail: 'dirk@contoso.com', accountEnabled: false });
  const twinA = person({ displayName: 'Info A', mail: 'info@contoso.com' });
  const twinB = person({ displayName: 'Info B', upn: 'x@contoso.com', mail: 'INFO@contoso.com' });
  // `shared@` is one person's UPN and another's mail: mail wins.
  const sharedMail = person({ displayName: 'Shared mail', mail: 'shared@contoso.com' });
  const sharedUpn = person({ displayName: 'Shared upn', upn: 'shared@contoso.com' });
  // Deprovisioned with the mail, active with the UPN: the mail match decides (inactive).
  const goneMail = person({ displayName: 'Gone', mail: 'gone@contoso.com', status: 'deprovisioned' });
  const goneUpn = person({ displayName: 'Active by upn', upn: 'gone@contoso.com' });
  const store = reader([paula, upnOnly, left, disabled, twinA, twinB, sharedMail, sharedUpn, goneMail, goneUpn]);

  it('answers one entry per stated address, in order, with the stated spelling', async () => {
    const { d, lines } = deps(store);
    const svc = createDirectoryPeopleService(d, PLUGIN);
    const emails = [
      '  PAULA.meier@contoso.com ',
      'robo@contoso.com',
      'lena@contoso.com',
      'dirk@contoso.com',
      'info@contoso.com',
      'nobody@contoso.com',
      'not an address',
      'shared@contoso.com',
      'gone@contoso.com',
      'robo@contoso.com',
    ];
    const r = answered(await svc.resolveByEmail(emails));
    assert.equal(r.syncedAt, SYNCED.toISOString());
    assert.deepEqual(
      r.results.map((x) => x.email),
      emails,
    );
    assert.deepEqual(r.results[0], {
      outcome: 'resolved',
      email: '  PAULA.meier@contoso.com ',
      matchedOn: 'mail',
      person: { personId: paula.id, tenantId: TENANT, objectId: paula.externalId },
    });
    assert.deepEqual(r.results[1], {
      outcome: 'resolved',
      email: 'robo@contoso.com',
      matchedOn: 'upn',
      person: { personId: upnOnly.id, tenantId: TENANT, objectId: upnOnly.externalId },
    });
    const names = new Map(store.people.map((p) => [p.id, p.displayName]));
    const reasons = r.results.map((x) => (x.outcome === 'resolved' ? `ok:${names.get(x.person.personId) ?? '?'}` : x.reason));
    assert.deepEqual(reasons, [
      'ok:Paula',
      'ok:Robo',
      'inactive',
      'inactive',
      'ambiguous',
      'not_found',
      'invalid_email',
      'ok:Shared mail',
      'inactive',
      'ok:Robo',
    ]);
    // Deduplicated, normalised, the invalid one never reaches the store.
    assert.deepEqual(store.calls.at(-1)?.sort(), [
      'dirk@contoso.com',
      'gone@contoso.com',
      'info@contoso.com',
      'lena@contoso.com',
      'nobody@contoso.com',
      'paula.meier@contoso.com',
      'robo@contoso.com',
      'shared@contoso.com',
    ]);
    // One log line with counts, no address.
    const line = lines.at(-1) ?? '';
    assert.match(line, /resolveByEmail 10 address\(es\)/);
    assert.match(line, /resolved_mail=2/);
    assert.match(line, /resolved_upn=2/);
    assert.match(line, /inactive=3/);
    assert.doesNotMatch(line, /contoso/);
  });

  it('answers two ids and the tenant: no name, mail or UPN', async () => {
    const { d } = deps(store);
    const r = answered(await createDirectoryPeopleService(d, PLUGIN).resolveByEmail(['pm@contoso.com']));
    const entry = r.results[0];
    assert.ok(entry?.outcome === 'resolved');
    // pm@ is Paula's UPN, nobody's mail → UPN fallback.
    assert.equal(entry.matchedOn, 'upn');
    assert.deepEqual(Object.keys(entry.person).sort(), ['objectId', 'personId', 'tenantId']);
    assert.ok(Object.isFrozen(entry.person) && Object.isFrozen(r) && Object.isFrozen(r.results));
  });

  it('an empty request is answered with no entries', async () => {
    const { d } = deps(store);
    assert.deepEqual(answered(await createDirectoryPeopleService(d, PLUGIN).resolveByEmail([])).results, []);
  });

  it('normaliseAddress keeps junk out and lowercases', () => {
    assert.equal(normaliseAddress(' A@B.de '), 'a@b.de');
    for (const bad of ['', 'a@b', 'a b@c.de', '@c.de', 'a@@c.de', `${'a'.repeat(320)}@c.de`]) {
      assert.equal(normaliseAddress(bad), undefined, bad);
    }
  });
});

describe('ADR-0416 · the directory that cannot answer says why', () => {
  it('not_declared before anything else', async () => {
    const store = reader([]);
    const { d } = deps(store);
    const r = await createDirectoryPeopleService(d, '@acme/other').resolveByEmail(['a@b.de']);
    assert.equal(unavailableCode(r), 'not_declared');
    assert.deepEqual(store.calls, []);
  });

  it('invalid_request: no array, more than 200, or a non-string entry', async () => {
    const { d } = deps(reader([]));
    const svc = createDirectoryPeopleService(d, PLUGIN);
    assert.equal(unavailableCode(await svc.resolveByEmail('a@b.de' as never)), 'invalid_request');
    assert.equal(unavailableCode(await svc.resolveByEmail(Array.from({ length: 201 }, (_, i) => `u${String(i)}@b.de`))), 'invalid_request');
    assert.equal(unavailableCode(await svc.resolveByEmail(['a@b.de', 7 as never])), 'invalid_request');
    assert.equal(answered(await svc.resolveByEmail(Array.from({ length: 200 }, (_, i) => `u${String(i)}@b.de`))).results.length, 200);
  });

  it('no_directory: no database, or no source registered', async () => {
    assert.equal(unavailableCode(await createDirectoryPeopleService(deps(undefined).d, PLUGIN).resolveByEmail(['a@b.de'])), 'no_directory');
    const { d } = deps(reader([]), { sources: () => [] });
    assert.equal(unavailableCode(await createDirectoryPeopleService(d, PLUGIN).resolveByEmail(['a@b.de'])), 'no_directory');
  });

  it('never_synced: no completed run yet, also after a failed one (Graph 403), without the error text', async () => {
    const none = deps(reader([], null)).d;
    assert.equal(unavailableCode(await createDirectoryPeopleService(none, PLUGIN).resolveByEmail(['a@b.de'])), 'never_synced');
    const failed = deps(reader([], { lastCompletedAt: null, lastError: 'Graph 403 Authorization_RequestDenied' })).d;
    const r = await createDirectoryPeopleService(failed, PLUGIN).resolveByEmail(['a@b.de']);
    assert.equal(unavailableCode(r), 'never_synced');
    assert.doesNotMatch(JSON.stringify(r), /403|Authorization/);
  });

  it('never_synced when one of two tenants never completed; syncedAt is the older run otherwise', async () => {
    const other = '99999999-2222-4333-8444-555555555555';
    const older = new Date('2026-12-07T00:00:00.000Z');
    const base = reader([]);
    const store: DirectoryPeopleReader = {
      ...base,
      getSyncState: async (source, tenantId) => ({
        ...(await base.getSyncState(source, tenantId))!,
        lastCompletedAt: tenantId === other ? older : SYNCED,
      }),
    };
    const two = deps(store, { sources: () => [{ source: 'entra', tenantId: TENANT }, { source: 'entra', tenantId: other }] }).d;
    assert.equal(answered(await createDirectoryPeopleService(two, PLUGIN).resolveByEmail(['a@b.de'])).syncedAt, older.toISOString());
    const missing: DirectoryPeopleReader = {
      ...base,
      getSyncState: async (source, tenantId) => (tenantId === other ? null : base.getSyncState(source, tenantId)),
    };
    const half = deps(missing, { sources: two.sources }).d;
    assert.equal(unavailableCode(await createDirectoryPeopleService(half, PLUGIN).resolveByEmail(['a@b.de'])), 'never_synced');
  });

  it('failed: a read error answers a fixed sentence; the log names only the error class and code', async () => {
    const store: DirectoryPeopleReader = {
      ...reader([]),
      findByAddresses: async () => {
        throw Object.assign(new Error('value a@b.de violates connection to 10.0.0.5'), { code: '57P01' });
      },
    };
    const quota = new InMemoryDirectoryResolveQuota();
    const { d, lines } = deps(store, { quota, dailyLimit: async () => 1 });
    const r = await createDirectoryPeopleService(d, PLUGIN).resolveByEmail(['a@b.de']);
    assert.equal(unavailableCode(r), 'failed');
    const log = lines.join('\n');
    assert.doesNotMatch(JSON.stringify(r), /10\.0\.0\.5/);
    assert.doesNotMatch(log, /10\.0\.0\.5|a@b\.de/);
    assert.match(log, /read failed \(Error 57P01\)/);
    // undo: the failed call gave its address back, so a bound of 1 still admits a new one.
    assert.equal((await quota.admit(PLUGIN, ['z@b.de'], 1, new Date())).admitted, true, 'a failed read consumed nothing');
  });

  it('warns in the log when a sync after the last completed one failed (stale data)', async () => {
    const { d, lines } = deps(reader([], { lastCompletedAt: SYNCED, lastError: 'Graph 403' }));
    const r = answered(await createDirectoryPeopleService(d, PLUGIN).resolveByEmail(['a@b.de']));
    assert.equal(r.syncedAt, SYNCED.toISOString());
    assert.match(lines.join('\n'), /answers from data synced 2026-12-08T06:00:00.000Z — a later sync failed/);
    assert.doesNotMatch(lines.join('\n'), /403/);
  });
});

describe('ADR-0416 · distinct addresses per plugin and day (security review #2567, finding 9)', () => {
  it('refuses a call whose new addresses pass the bound; repeats are free; the next UTC day starts over', async () => {
    let now = new Date('2026-12-08T10:00:00.000Z');
    const quota = new InMemoryDirectoryResolveQuota();
    const store = reader([]);
    const { d, lines } = deps(store, { quota, dailyLimit: async () => 3, now: () => now });
    const svc = createDirectoryPeopleService(d, PLUGIN);
    answered(await svc.resolveByEmail(['a@b.de', 'B@b.de']));
    // Same two again (another spelling) plus one new: 3 of 3.
    answered(await svc.resolveByEmail(['A@b.de', 'b@b.de', 'c@b.de', 'junk']));
    const calls = store.calls.length;
    const refused = await svc.resolveByEmail(['a@b.de', 'secret.person@b.de']);
    assert.equal(unavailableCode(refused), 'quota_exceeded');
    assert.equal(store.calls.length, calls, 'a refused call reads nothing');
    const log = lines.join('\n');
    assert.match(log, /would pass the day's bound \(3\/3 used\)/);
    assert.doesNotMatch(log, /@b\.de/, 'no log line names an address');
    assert.doesNotMatch(JSON.stringify(refused), /secret\.person/);
    // Asking again only about known ones still works.
    answered(await svc.resolveByEmail(['c@b.de']));
    // Another plugin has its own count.
    const other = createDirectoryPeopleService({ ...d, declaresResolve: () => true }, '@acme/other');
    answered(await other.resolveByEmail(['d@b.de']));
    now = new Date('2026-12-09T00:00:01.000Z');
    answered(await svc.resolveByEmail(['d@b.de', 'e@b.de']));
  });

  it('an unavailable directory consumes nothing', async () => {
    const quota = new InMemoryDirectoryResolveQuota();
    const { d } = deps(reader([], null), { quota, dailyLimit: async () => 1 });
    const svc = createDirectoryPeopleService(d, PLUGIN);
    assert.equal(unavailableCode(await svc.resolveByEmail(['a@b.de'])), 'never_synced');
    assert.equal((await quota.admit(PLUGIN, ['z@b.de'], 1, new Date())).admitted, true);
  });

  it('undo gives back only the call\'s new addresses', async () => {
    const quota = new InMemoryDirectoryResolveQuota();
    const at = new Date('2026-12-08T10:00:00.000Z');
    await quota.admit(PLUGIN, ['a@b.de'], 2, at);
    const second = await quota.admit(PLUGIN, ['a@b.de', 'b@b.de'], 2, at);
    assert.ok(second.admitted);
    assert.equal(second.used, 2);
    await second.undo();
    const third = await quota.admit(PLUGIN, ['c@b.de'], 2, at);
    assert.ok(third.admitted, 'b@ was given back, a@ stays counted');
    assert.equal((await quota.admit(PLUGIN, ['d@b.de'], 2, at)).admitted, false);
  });

  it('the bound is the instance setting when it is a positive integer, else 2000 with a warning', async () => {
    const lines: string[] = [];
    const kv = (value: unknown) => ({ get: <T,>(): Promise<T | null> => Promise.resolve(value as T | null) });
    assert.equal(await readDailyLimit(undefined, (m) => lines.push(m)), 2000);
    assert.equal(await readDailyLimit(kv(null), (m) => lines.push(m)), 2000);
    assert.equal(await readDailyLimit(kv(50), (m) => lines.push(m)), 50);
    assert.equal(lines.length, 0);
    assert.equal(await readDailyLimit(kv('50'), (m) => lines.push(m)), 2000);
    assert.equal(await readDailyLimit(kv(0), (m) => lines.push(m)), 2000);
    assert.equal(lines.length, 2);
    assert.match(lines[0] ?? '', /directory_resolve_daily_limit is not a positive integer/);
  });
});

describe('ADR-0416 · currentTurnPerson answers from the kernel record of the turn', () => {
  const sender = person({ displayName: 'Sender', mail: 'sender@contoso.com' });
  const off = person({ displayName: 'Off', mail: 'off@contoso.com', accountEnabled: false });
  const elsewhere = person({ displayName: 'Elsewhere', tenantId: '99999999-2222-4333-8444-555555555555' });
  const store = reader([sender, off, elsewhere]);

  it('the active person of a registered tenant, as two ids', async () => {
    const { d } = deps(store, { turnPersonKey: () => sender.externalId.toUpperCase() });
    assert.deepEqual(await createDirectoryPeopleService(d, PLUGIN).currentTurnPerson(), {
      personId: sender.id,
      tenantId: TENANT,
      objectId: sender.externalId,
    });
  });

  it('undefined outside a turn, without the declaration, for a disabled person, another tenant, no store', async () => {
    const cases: Array<[string, Partial<DirectoryPeopleServiceDeps>, string]> = [
      ['no turn', { turnPersonKey: () => undefined }, PLUGIN],
      ['not declared', { turnPersonKey: () => sender.externalId }, '@acme/other'],
      ['disabled', { turnPersonKey: () => off.externalId }, PLUGIN],
      ['other tenant', { turnPersonKey: () => elsewhere.externalId }, PLUGIN],
      ['no store', { turnPersonKey: () => sender.externalId, store: () => undefined }, PLUGIN],
    ];
    for (const [label, over, plugin] of cases) {
      const { d } = deps(store, over);
      assert.equal(await createDirectoryPeopleService(d, plugin).currentTurnPerson(), undefined, label);
    }
  });

  it('the kernel record keeps the person key; a turn scope built from it never carries it', async () => {
    const grants = { holdsPlugin: () => true } as never;
    const turn = openAgentTurn(grants, { agentSlug: 'belegbert', mcpUserKey: 'k', directoryPersonKey: sender.externalId });
    const { d } = deps(store, { turnPersonKey: () => kernelTurnIdentity()?.directoryPersonKey });
    const svc = createDirectoryPeopleService(d, PLUGIN);
    const inside = await turn.run(async () => ({
      person: await svc.currentTurnPerson(),
      scope: scopeWithIdentity(undefined, kernelTurnIdentity()),
    }));
    assert.equal(inside.person?.personId, sender.id);
    assert.equal((inside.scope as unknown as Record<string, unknown>)['directoryPersonKey'], undefined);
    assert.equal(inside.scope.mcpUserKey, 'k');
    turn.end();
    assert.equal(await turn.run(() => svc.currentTurnPerson()), undefined, 'an ended turn names nobody');
  });

  it('a read error is undefined, logged', async () => {
    const failing: DirectoryPeopleReader = {
      ...store,
      findActiveByObjectId: async () => {
        throw new Error('pool gone');
      },
    };
    const { d, lines } = deps(failing, { turnPersonKey: () => sender.externalId });
    assert.equal(await createDirectoryPeopleService(d, PLUGIN).currentTurnPerson(), undefined);
    assert.match(lines.join('\n'), /currentTurnPerson read failed \(Error\)/);
    assert.doesNotMatch(lines.join('\n'), /pool gone/);
  });
});

describe('ADR-0408 · directoryPeople@1 is a frozen facade per caller', () => {
  it('has exactly resolveByEmail and currentTurnPerson, bound to the caller', async () => {
    const store = reader([person({ displayName: 'Paula', mail: 'p@contoso.com' })]);
    const { d } = deps(store);
    const registry = new ServiceRegistry();
    registry.decorateOnProvide(DIRECTORY_PEOPLE_SERVICE_NAME, (impl) => impl, { providers: [] });
    registry.provide(DIRECTORY_PEOPLE_SERVICE_NAME, directoryPeopleService(d));
    const mine = registry.get<DirectoryPeopleService>(DIRECTORY_PEOPLE_SERVICE_NAME, { agentId: PLUGIN, pluginId: PLUGIN });
    const theirs = registry.get<DirectoryPeopleService>(DIRECTORY_PEOPLE_SERVICE_NAME, {
      agentId: '@acme/other',
      pluginId: '@acme/other',
    });
    assert.ok(mine && theirs);
    assert.deepEqual(Reflect.ownKeys(mine), ['resolveByEmail', 'currentTurnPerson']);
    assert.ok(Object.isFrozen(mine));
    assert.equal(answered(await mine.resolveByEmail(['p@contoso.com'])).results[0]?.outcome, 'resolved');
    // The caller is the registry's, not something the plugin states.
    assert.equal(unavailableCode(await theirs.resolveByEmail(['p@contoso.com'])), 'not_declared');
    assert.ok(registry.get(DIRECTORY_PEOPLE_SERVICE_NAME, KERNEL_SERVICE_CALLER));
  });

  it('no plugin may provide or replace the name', () => {
    const registry = new ServiceRegistry();
    registry.decorateOnProvide(DIRECTORY_PEOPLE_SERVICE_NAME, (impl) => impl, { providers: [] });
    assert.throws(() => registry.provide(DIRECTORY_PEOPLE_SERVICE_NAME, {}, '@acme/evil'), /provided only by/);
    registry.provide(DIRECTORY_PEOPLE_SERVICE_NAME, directoryPeopleService(deps(reader([])).d));
    assert.throws(() => registry.replace(DIRECTORY_PEOPLE_SERVICE_NAME, {}, '@acme/evil'), /cannot replace/);
  });
});

function manifest(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    schema_version: '1',
    identity: { id: PLUGIN, kind: 'integration', domain: 'test', name: 'Expenses', version: '1.0.0' },
    ...extra,
  };
}

function catalogOf(plugin: Plugin): PluginCatalog {
  const entry = {
    plugin,
    manifest: {},
    source_path: `/abs/${plugin.id}/manifest.yaml`,
    source_kind: 'manifest-v1',
    origin: 'installed',
  } as unknown as PluginCatalogEntry;
  return {
    list: () => [entry],
    get: (q: string) => (q === plugin.id ? entry : undefined),
    isBundledId: () => false,
  } as unknown as PluginCatalog;
}

function contextFor(plugin: Plugin, serviceRegistry: ServiceRegistry) {
  return createPluginContext({
    agentId: plugin.id,
    vault: { get: async () => undefined, listKeys: async () => [] } as unknown as CreatePluginContextOptions['vault'],
    registry: { has: () => true, list: () => [], get: () => undefined } as unknown as CreatePluginContextOptions['registry'],
    catalog: catalogOf(plugin),
    serviceRegistry,
    nativeToolRegistry: { register: () => () => {}, registerHandler: () => () => {} } as unknown as CreatePluginContextOptions['nativeToolRegistry'],
    routeRegistry: { register: () => () => {}, list: () => [], disposeBySource: () => 0 } as unknown as CreatePluginContextOptions['routeRegistry'],
    jobScheduler: { register: () => () => {}, stopForPlugin: () => {} } as unknown as CreatePluginContextOptions['jobScheduler'],
    notificationRouter: { dispatch: () => {}, registerChannel: () => () => {} } as unknown as CreatePluginContextOptions['notificationRouter'],
    uiRouteCatalog: { register: () => () => {}, registerNav: () => () => {} } as unknown as CreatePluginContextOptions['uiRouteCatalog'],
    logger: () => {},
  } satisfies CreatePluginContextOptions);
}

describe('ADR-0416 · declared in the manifest', () => {
  it('parses permissions.directory.resolve; unknown entries and shapes are dropped', () => {
    const declared = adaptManifestV1(manifest({ permissions: { directory: { resolve: ['email', 'name', 'email'] } } }));
    assert.deepEqual(declared?.permissions_summary.directory_resolve, ['email']);
    assert.deepEqual(adaptManifestV1(manifest({ permissions: {} }))?.permissions_summary.directory_resolve, []);
    assert.deepEqual(
      adaptManifestV1(manifest({ permissions: { directory: true } }))?.permissions_summary.directory_resolve,
      [],
    );
  });

  it('a plugin reaches the facade through ctx.services only with optional_requires; the facade checks permissions.directory', async () => {
    const store = reader([person({ displayName: 'Paula', mail: 'p@contoso.com' })]);
    const serviceRegistry = new ServiceRegistry();
    const make = (plugin: Plugin) =>
      directoryPeopleService({
        store: () => store,
        sources: () => [{ source: 'entra', tenantId: TENANT }],
        declaresResolve: (id) => (id === plugin.id ? (plugin.permissions_summary.directory_resolve ?? []).includes('email') : false),
        turnPersonKey: () => undefined,
        log: () => {},
      });

    const undeclared = adaptManifestV1(manifest({}))!;
    serviceRegistry.provide(DIRECTORY_PEOPLE_SERVICE_NAME, make(undeclared));
    assert.throws(() => contextFor(undeclared, serviceRegistry).services.get(DIRECTORY_PEOPLE_SERVICE_NAME), ServiceNotDeclaredError);

    const requiresOnly = adaptManifestV1(manifest({ optional_requires: ['directoryPeople@^1'] }))!;
    const svc1 = contextFor(requiresOnly, serviceRegistry).services.getOptional<DirectoryPeopleService>(DIRECTORY_PEOPLE_SERVICE_NAME);
    assert.ok(svc1);
    assert.equal(unavailableCode(await svc1.resolveByEmail(['p@contoso.com'])), 'not_declared');

    const full = adaptManifestV1(
      manifest({ optional_requires: ['directoryPeople@^1'], permissions: { directory: { resolve: ['email'] } } }),
    )!;
    const registry2 = new ServiceRegistry();
    registry2.provide(DIRECTORY_PEOPLE_SERVICE_NAME, make(full));
    const svc2 = contextFor(full, registry2).services.getOptional<DirectoryPeopleService>(DIRECTORY_PEOPLE_SERVICE_NAME);
    assert.equal(answered(await svc2!.resolveByEmail(['p@contoso.com'])).results[0]?.outcome, 'resolved');
  });

  it('an update that newly declares it needs the confirmation (adds_directory)', () => {
    const before = adaptManifestV1(manifest({}))!;
    const after = adaptManifestV1(manifest({ permissions: { directory: { resolve: ['email'] } } }))!;
    assert.equal(addsDirectory(before, after), true);
    assert.deepEqual(updateConfirmationReasons(before, after), ['adds_directory']);
    assert.deepEqual(updateConfirmationReasons(after, after), []);
    assert.deepEqual(updateConfirmationReasons(after, before), []);
  });
});
