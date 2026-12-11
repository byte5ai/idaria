/**
 * #2599 — a failed install can leave a half install that a retry must not
 * take for a finished one.
 *
 * Seen on idaria-dev: `POST /teams/{id}/installedApps` answered 400 ("Failed
 * to execute Skype backend S2S request BulkMembershipS2SRequest"). Graph had
 * created the app installation, but the bot never joined the team. The
 * replication wait retried, Graph answered 409, the connector reported
 * `already-existed`, and the runner marked the identity `installed`. Teams
 * never listed the bot; removing the app from the team and installing it
 * again fixed it.
 *
 * The runner now distrusts `already-existed` in a target where an install of
 * its own failed (in this run or an earlier one of the same process): it
 * removes the app from that target and installs it once more, and retries
 * while Graph still reports the removed app. A clean `already-existed`
 * (nothing failed there before) stays idempotent.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { TimerSeam } from '../src/plugins/jobScheduler.js';
import {
  TeamsProvisioningJobRunner,
  type ProvisionTeamsIdentityRequest,
  type TeamsIdentityJobRecord,
  type TeamsIdentityJobStore,
  type TeamsProvisionerPort,
} from '../src/services/teamsProvisioningJob.js';

function immediateTimers(): TimerSeam {
  return {
    setTimeout(cb) {
      cb();
      return 1;
    },
    clearTimeout() {},
    setInterval() {
      throw new Error('runner must not use setInterval');
    },
    clearInterval() {},
  };
}

function makeStore(overrides: Partial<TeamsIdentityJobRecord> = {}) {
  const store: TeamsIdentityJobStore & { row: TeamsIdentityJobRecord } = {
    row: {
      agentId: 'agent-1',
      botSlug: 'sales-bot',
      displayName: 'Sales',
      state: 'pending',
      appId: null,
      tenantId: null,
      teamsAppId: null,
      teamsAppExternalId: null,
      lastError: null,
      ...overrides,
    },
    async getByAgentId(agentId) {
      return store.row.agentId === agentId ? store.row : undefined;
    },
    async update(_agentId, patch) {
      store.row = {
        ...store.row,
        ...(patch.state !== undefined ? { state: patch.state } : {}),
        ...(patch.appId !== undefined ? { appId: patch.appId } : {}),
        ...(patch.tenantId !== undefined ? { tenantId: patch.tenantId } : {}),
        ...(patch.teamsAppId !== undefined ? { teamsAppId: patch.teamsAppId } : {}),
        ...(patch.teamsAppExternalId !== undefined ? { teamsAppExternalId: patch.teamsAppExternalId } : {}),
        ...(patch.lastError !== undefined ? { lastError: patch.lastError, errorCode: patch.errorCode ?? null } : {}),
      };
      return store.row;
    },
  };
  return store;
}

/** The 400 of the field report: Graph names no reason the runner knows. */
function bulkMembershipBadRequest(): Error {
  const err = new Error(
    'graph teams.installedApps.add 400 POST https://graph.microsoft.com/v1.0/teams/team-42/installedApps ' +
      'body={"error":{"code":"BadRequest","message":"Failed to execute Skype backend S2S request BulkMembershipS2SRequest`1 "}}',
  );
  err.name = 'ProvisioningRequestError';
  Object.assign(err, { resource: 'graph', step: 'teams.installedApps.add', status: 400 });
  return err;
}

interface GraphBehaviour {
  /** Install attempts (1-based) that fail with the 400 AFTER Graph created the installation. */
  readonly halfInstallOn?: readonly number[];
  /** The target already holds an installation when the run starts. */
  readonly preinstalled?: boolean;
  /** Model a connector < 0.4.0 / < 0.7.0: the uninstall methods are absent. */
  readonly noUninstall?: boolean;
  /** Installs right after a removal that still hear `already-existed` (Graph lags). */
  readonly removalLag?: number;
}

/**
 * A provisioner whose targets behave like Graph's `installedApps`: an install
 * into a target that holds the app answers `already-existed`, the 400 of the
 * field report leaves the installation behind, an uninstall removes it.
 */
function makeProvisioner(behaviour: GraphBehaviour = {}, catalog?: string) {
  const calls: string[] = [];
  const installed = new Set<string>(behaviour.preinstalled === true ? ['team-42', '19:chat@thread.v2'] : []);
  let inCatalog = catalog;
  let attempts = 0;
  let lagging = 0;
  const install = (target: string): 'created' | 'already-existed' => {
    attempts += 1;
    if (lagging > 0) {
      lagging -= 1;
      return 'already-existed';
    }
    if (installed.has(target)) return 'already-existed';
    installed.add(target);
    if (behaviour.halfInstallOn?.includes(attempts) === true) throw bulkMembershipBadRequest();
    return 'created';
  };
  const provisioner: TeamsProvisionerPort = {
    async createAppRegistration(input) {
      await input.onRegistrationCreated?.({ appId: 'app-123', tenantId: 'tenant-9' }, 'created');
      return { outcome: 'created', value: { appId: 'app-123', registration: { tenantId: 'tenant-9' } } };
    },
    async createBot(input) {
      return { kind: 'provisioned', bot: { outcome: 'created', value: { botName: input.botName } } };
    },
    buildAppPackage() {
      return new Uint8Array([80, 75]);
    },
    async uploadToCatalog() {
      inCatalog ??= 'catalog-77';
      return { outcome: 'created', value: { teamsAppId: inCatalog } };
    },
    async getCatalogApp() {
      return inCatalog !== undefined ? { found: true, teamsAppId: inCatalog } : { found: false };
    },
    async installToTeam(input) {
      calls.push(`installToTeam:${input.teamId}`);
      return { outcome: install(input.teamId), value: { teamId: input.teamId, teamsAppId: input.teamsAppId } };
    },
    async installToChat(input) {
      calls.push(`installToChat:${input.chatId}`);
      return { outcome: install(input.chatId), value: { chatId: input.chatId, teamsAppId: input.teamsAppId } };
    },
    ...(behaviour.noUninstall === true
      ? {}
      : {
          async uninstallFromTeam(input: { readonly teamId: string; readonly teamsAppId: string }) {
            calls.push(`uninstallFromTeam:${input.teamId}:${input.teamsAppId}`);
            lagging = behaviour.removalLag ?? 0;
            return { outcome: installed.delete(input.teamId) ? 'uninstalled' : 'already-absent' };
          },
          async uninstallFromChat(input: { readonly chatId: string; readonly teamsAppId: string }) {
            calls.push(`uninstallFromChat:${input.chatId}:${input.teamsAppId}`);
            lagging = behaviour.removalLag ?? 0;
            return { outcome: installed.delete(input.chatId) ? 'uninstalled' : 'already-absent' };
          },
        }),
  };
  return { provisioner, calls };
}

function makeRunner(
  store: ReturnType<typeof makeStore>,
  provisioner: TeamsProvisionerPort,
  logs: string[] = [],
): TeamsProvisioningJobRunner {
  return new TeamsProvisioningJobRunner({
    store,
    getProvisioner: () => provisioner,
    buildMessagingEndpoint: (slug) => `https://mw.example.com/api/teams/${slug}/messages`,
    loadPackageAssets: async () => ({
      manifestTemplate: '{"id":"{{APP_ID}}"}',
      params: { APP_ID: 'app-123' },
      icons: { color: new Uint8Array([1]), outline: new Uint8Array([2]) },
      externalId: 'external-abc',
    }),
    timers: immediateTimers(),
    maxAttempts: 5,
    baseRetryDelayMs: 10,
    catalogReplicationDelayMs: 10,
    log: (line) => logs.push(line),
  });
}

const TEAM: ProvisionTeamsIdentityRequest = { agentId: 'agent-1', teamId: 'team-42' };

/** A row whose app is published; the next run goes straight to the install. */
const PUBLISHED: Partial<TeamsIdentityJobRecord> = {
  state: 'catalog_uploaded',
  appId: 'app-123',
  tenantId: 'tenant-9',
  teamsAppId: 'catalog-77',
  teamsAppExternalId: 'external-abc',
};

const CHAT: ProvisionTeamsIdentityRequest = { agentId: 'agent-1', teamId: '19:chat@thread.v2', targetKind: 'group-chat' };

describe('#2599 — a half install is completed, not reported as installed', () => {
  it('one run: the 400 left an installation, the retry hears already-existed and installs again', async () => {
    const store = makeStore();
    const { provisioner, calls } = makeProvisioner({ halfInstallOn: [1] });
    const result = await makeRunner(store, provisioner).enqueue(TEAM);
    assert.equal(result.status, 'installed');
    assert.deepEqual(calls, [
      'installToTeam:team-42',
      'installToTeam:team-42',
      'uninstallFromTeam:team-42:catalog-77',
      'installToTeam:team-42',
    ]);
    assert.equal(store.row.state, 'installed');
    assert.equal(store.row.lastError, null);
  });

  it('the administrator’s retry run after a failed run does the same', async () => {
    // A published entry: the 400 is a verdict at once (no replication window
    // this run), so the first run fails and leaves the half install.
    const store = makeStore(PUBLISHED);
    const { provisioner, calls } = makeProvisioner({ halfInstallOn: [1] }, 'catalog-77');
    const runner = makeRunner(store, provisioner);
    assert.equal((await runner.enqueue(TEAM)).status, 'failed');
    const result = await runner.enqueue(TEAM);
    assert.equal(result.status, 'installed');
    assert.deepEqual(calls, [
      'installToTeam:team-42',
      'installToTeam:team-42',
      'uninstallFromTeam:team-42:catalog-77',
      'installToTeam:team-42',
    ]);
  });

  it('a chat target is removed from the chat, not from a team', async () => {
    const store = makeStore({ ...PUBLISHED, targetKind: 'group-chat' });
    const { provisioner, calls } = makeProvisioner({ halfInstallOn: [1] }, 'catalog-77');
    const runner = makeRunner(store, provisioner);
    await runner.enqueue(CHAT);
    const result = await runner.enqueue(CHAT);
    assert.equal(result.status, 'installed');
    assert.deepEqual(calls.slice(1), [
      'installToChat:19:chat@thread.v2',
      'uninstallFromChat:19:chat@thread.v2:catalog-77',
      'installToChat:19:chat@thread.v2',
    ]);
  });

  it('Graph still reporting the removed app is retried, without a second removal', async () => {
    const store = makeStore();
    const { provisioner, calls } = makeProvisioner({ halfInstallOn: [1], removalLag: 2 });
    const result = await makeRunner(store, provisioner).enqueue(TEAM);
    assert.equal(result.status, 'installed');
    assert.equal(calls.filter((c) => c.startsWith('uninstall')).length, 1, 'removed once');
    assert.deepEqual(calls.slice(-2), ['installToTeam:team-42', 'installToTeam:team-42']);
    assert.equal(store.row.state, 'installed');
  });

  it('an already-existed with no failed attempt before stays idempotent', async () => {
    const store = makeStore(PUBLISHED);
    const { provisioner, calls } = makeProvisioner({ preinstalled: true }, 'catalog-77');
    const result = await makeRunner(store, provisioner).enqueue(TEAM);
    assert.equal(result.status, 'installed');
    assert.deepEqual(calls, ['installToTeam:team-42']);
  });

  it('a failed install in another target does not make this one suspect', async () => {
    const store = makeStore(PUBLISHED);
    const { provisioner, calls } = makeProvisioner({ halfInstallOn: [1], preinstalled: true }, 'catalog-77');
    const runner = makeRunner(store, provisioner);
    // Team B fails (and keeps its half install); team-42 already holds a working install.
    assert.equal((await runner.enqueue({ agentId: 'agent-1', teamId: 'team-b' })).status, 'failed');
    assert.equal((await runner.enqueue(TEAM)).status, 'installed');
    assert.deepEqual(calls, ['installToTeam:team-b', 'installToTeam:team-42']);
  });

  it('a connector without the uninstall method keeps the old outcome and says so in the log', async () => {
    const store = makeStore();
    const logs: string[] = [];
    const { provisioner, calls } = makeProvisioner({ halfInstallOn: [1], noUninstall: true });
    const result = await makeRunner(store, provisioner, logs).enqueue(TEAM);
    assert.equal(result.status, 'installed');
    assert.deepEqual(calls, ['installToTeam:team-42', 'installToTeam:team-42']);
    assert.ok(
      logs.some((line) => line.includes('may be incomplete')),
      'the administrator learns why the bot may not show',
    );
  });
});
