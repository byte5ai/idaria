/**
 * #2735 — the converted routes: the store behind each fails, and the answer
 * carries the code and a fixed text, never the cause. The cause is logged.
 */

import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';

import express, { type Router } from 'express';

import { createAgentBuilderRouter } from '../src/routes/agentBuilder.js';
import { createAgentPrioritiesRouter } from '../src/routes/agentPriorities.js';
import { createBuilderRouter } from '../src/routes/builder.js';
import { registerBuilderInstallRoutes } from '../src/routes/builderInstall.js';
import { createBulkPromotionRouter } from '../src/routes/bulkPromotion.js';
import { createChatSessionsRouter } from '../src/routes/chatSessions.js';
import { createCredentialAskRouter } from '../src/routes/credentialAsks.js';
import { createDatasetsRouter } from '../src/routes/datasets.js';
import { createDevGraphRouter } from '../src/routes/devGraph.js';
import { createDevGraphLifecycleRouter } from '../src/routes/devGraphLifecycle.js';
import { createDuplicatesRouter } from '../src/routes/duplicates.js';
import { createInconsistenciesRouter } from '../src/routes/inconsistencies.js';
import { CHANGE_FAILED_TEXT, READ_FAILED_TEXT, REQUEST_FAILED_TEXT, WRITE_FAILED_TEXT } from '../src/routes/internalErrorAnswer.js';
import { createAdminDefaultAgentsRouter } from '../src/routes/managementLayer.js';
import { createMemoryPromoteRouter } from '../src/routes/memoryPromote.js';
import { createMemoryPurgeRouter } from '../src/routes/memoryPurge.js';
import { createModelWorkRouter } from '../src/routes/modelWork.js';
import { createAdminAgentsRouter } from '../src/routes/adminAgents.js';
import { createAdminChannelsRouter } from '../src/routes/adminChannels.js';
import { createAdminExecutionRouter } from '../src/routes/adminExecution.js';
import { createAdminTriggersRouter } from '../src/routes/adminTriggers.js';
import { createProfilesRouter } from '../src/routes/profiles.js';
import { createRoutinesRouter } from '../src/routes/routines.js';
import { inMemoryTransaction } from './_helpers/inMemoryTransaction.js';
import { createSkillPromotionRouter } from '../src/routes/skillPromotion.js';
import { createTopicsRouter } from '../src/routes/topics.js';
import { signIn } from './_helpers/requestIdentity.js';

const CAUSE = 'cause-marker: connection to 10.0.0.7 refused';
const UUID = '7f1b8a52-0000-4000-8000-00000000a11c';

/** A store whose every method rejects with {@link CAUSE}. */
const failing = new Proxy(
  {},
  { get: (_target, key) => (key === 'then' ? undefined : () => Promise.reject(new Error(CAUSE))) },
) as never;
const getFailing = (): never => failing;
/** A dependency the case does not reach. */
const unused = {} as never;

interface Case {
  readonly router: () => Router;
  readonly request: string;
  readonly body?: unknown;
  readonly code: string;
  readonly text: string;
  /** Further fields the answer keeps. */
  readonly extra?: Readonly<Record<string, unknown>>;
}

const duplicates = (): Router =>
  createDuplicatesRouter({ graph: failing, detector: failing, bulkDetect: failing, bulkExcerptDetect: failing });
const inconsistencies = (): Router => createInconsistenciesRouter({ graph: failing, detector: failing, bulkDetect: failing });
const topics = (): Router => createTopicsRouter({ service: failing });
const bulk = (): Router => createBulkPromotionRouter({ service: failing });
const lifecycle = (): Router => createDevGraphLifecycleRouter({ lifecycle: failing });
const priorities = (): Router => createAgentPrioritiesRouter({ store: failing });
const execution = (): Router =>
  createAdminExecutionRouter({ store: getFailing, agentBySlug: () => Promise.resolve(undefined), agentSlugs: () => Promise.resolve(new Map()) });
const routines = (): Router => createRoutinesRouter({ store: failing, runner: failing, runsStore: failing } as never);
const asks = (): Router => createCredentialAskRouter({ store: failing } as never);
const datasets = (): Router => createDatasetsRouter({ graph: failing });
const profiles = (): Router => createProfilesRouter({ registry: unused, catalog: unused, liveStorage: failing, snapshotService: failing, driftSweepPool: failing } as never);
const throwsNow = (): never => {
  throw new Error(CAUSE);
};
const configStore = new Proxy({}, { get: (_target, key) => (key === 'routing' ? failing : (failing as Record<PropertyKey, unknown>)[key]) });
const live = { getConfigStore: () => configStore, getRegistry: getFailing, getGraphStore: getFailing, getDirectoryRegistry: getFailing } as never;
const installRouter = (): Router => {
  const router = express.Router();
  registerBuilderInstallRoutes(router, { draftStore: failing, quota: failing, buildPipeline: failing, packageUploadService: failing } as never);
  return router;
};
const internal = { code: 'internal', extra: { error: 'internal' } };

const CASES: readonly Case[] = [
  { router: duplicates, request: 'GET /bulk-detect/preview', code: 'duplicates.bulk_preview_failed', text: READ_FAILED_TEXT },
  { router: duplicates, request: 'POST /bulk-detect', code: 'duplicates.bulk_run_failed', text: CHANGE_FAILED_TEXT },
  { router: duplicates, request: 'GET /excerpts', code: 'duplicates.excerpt_list_failed', text: READ_FAILED_TEXT },
  { router: duplicates, request: 'POST /detect', body: { mkId: 'mk:1' }, code: 'duplicates.detect_failed', text: CHANGE_FAILED_TEXT },
  { router: duplicates, request: 'GET /excerpts/bulk-detect/preview', code: 'duplicates.excerpt_bulk_preview_failed', text: READ_FAILED_TEXT },
  { router: duplicates, request: 'POST /excerpts/bulk-detect', code: 'duplicates.excerpt_bulk_run_failed', text: CHANGE_FAILED_TEXT },
  { router: duplicates, request: 'POST /excerpts/detect', body: { excerptId: 'ex:1' }, code: 'duplicates.excerpt_detect_failed', text: CHANGE_FAILED_TEXT },
  { router: duplicates, request: 'GET /excerpts/ex-1', code: 'duplicates.excerpt_get_failed', text: READ_FAILED_TEXT },
  { router: duplicates, request: 'POST /excerpts/ex-1/resolve', body: { resolution: 'keep_a' }, code: 'duplicates.excerpt_resolve_failed', text: CHANGE_FAILED_TEXT },
  { router: inconsistencies, request: 'GET /bulk-detect/preview', code: 'inconsistency.bulk_preview_failed', text: READ_FAILED_TEXT },
  { router: inconsistencies, request: 'POST /bulk-detect', code: 'inconsistency.bulk_run_failed', text: CHANGE_FAILED_TEXT },
  { router: inconsistencies, request: 'POST /detect', body: { mkId: 'mk:1' }, code: 'inconsistency.detect_failed', text: CHANGE_FAILED_TEXT },
  { router: topics, request: 'GET /', code: 'topics.list_failed', text: READ_FAILED_TEXT },
  { router: topics, request: 'POST /recluster', code: 'topics.recluster_failed', text: CHANGE_FAILED_TEXT },
  { router: topics, request: 'GET /t1', code: 'topics.get_failed', text: READ_FAILED_TEXT },
  { router: bulk, request: 'GET /retired', code: 'bulk.retired_failed', text: READ_FAILED_TEXT },
  { router: bulk, request: 'GET /preview', code: 'bulk.preview_failed', text: READ_FAILED_TEXT },
  { router: bulk, request: 'POST /', body: { threshold: 0.7 }, code: 'bulk.run_failed', text: CHANGE_FAILED_TEXT },
  { router: () => createBulkPromotionRouter({ service: failing, unretire: () => Promise.reject(new Error(CAUSE)) } as never), request: 'POST /unretire', body: { turnId: 't1' }, code: 'bulk.unretire_failed', text: CHANGE_FAILED_TEXT },
  { router: lifecycle, request: 'GET /stats', code: 'graph_lifecycle.read_failed', text: READ_FAILED_TEXT, extra: { error: READ_FAILED_TEXT } },
  { router: lifecycle, request: 'POST /run-decay', code: 'graph_lifecycle.run_failed', text: CHANGE_FAILED_TEXT, extra: { ok: false, error: CHANGE_FAILED_TEXT } },
  { router: lifecycle, request: 'POST /run-gc', code: 'graph_lifecycle.run_failed', text: CHANGE_FAILED_TEXT, extra: { ok: false, error: CHANGE_FAILED_TEXT } },
  { router: lifecycle, request: 'POST /run-access-flush', code: 'graph_lifecycle.run_failed', text: CHANGE_FAILED_TEXT, extra: { ok: false, error: CHANGE_FAILED_TEXT } },
  { router: priorities, request: 'GET /agent-1', code: 'agent_priorities.read_failed', text: READ_FAILED_TEXT, extra: { error: READ_FAILED_TEXT } },
  { router: priorities, request: 'POST /agent-1/turn%3A1', body: { action: 'boost' }, code: 'agent_priorities.write_failed', text: WRITE_FAILED_TEXT, extra: { ok: false, error: WRITE_FAILED_TEXT } },
  { router: priorities, request: 'DELETE /agent-1/turn%3A1', code: 'agent_priorities.delete_failed', text: WRITE_FAILED_TEXT, extra: { ok: false, error: WRITE_FAILED_TEXT } },
  { router: () => createDevGraphRouter({ graph: failing }), request: 'GET /stats', code: 'dev_graph.read_failed', text: READ_FAILED_TEXT, extra: { error: READ_FAILED_TEXT } },
  ...['/sessions', '/session/s1', '/run?turnId=t1', '/neighbors?nodeId=n1', '/memories', '/topics', '/issues', '/plans?scope=s1'].map((path) => ({
    router: () => createDevGraphRouter({ graph: failing }), request: `GET ${path}`, code: 'dev_graph.read_failed', text: READ_FAILED_TEXT, extra: { error: READ_FAILED_TEXT },
  })),
  { router: () => createModelWorkRouter({ runs: failing }), request: 'GET /', code: 'model_work.failed', text: READ_FAILED_TEXT },
  { router: execution, request: 'GET /', code: 'execution.failed', text: READ_FAILED_TEXT },
  { router: execution, request: 'POST /kill-switches', body: { level: 'instance', reason: 'test' }, code: 'execution.failed', text: CHANGE_FAILED_TEXT },
  { router: execution, request: `DELETE /kill-switches/${UUID}`, code: 'execution.failed', text: CHANGE_FAILED_TEXT },
  { router: execution, request: `POST /reservations/${UUID}/release`, code: 'execution.failed', text: CHANGE_FAILED_TEXT },
  { router: () => createAdminExecutionRouter({ store: getFailing, agentBySlug: failing, agentSlugs: failing, discussions: getFailing }), request: `POST /discussions/${UUID}/stop`, code: 'execution.failed', text: CHANGE_FAILED_TEXT },
  { router: routines, request: `GET /${UUID}/runs`, code: 'routines.runs_list_failed', text: READ_FAILED_TEXT },
  { router: routines, request: `PUT /${UUID}/template`, body: { template: null }, code: 'routines.template_update_failed', text: CHANGE_FAILED_TEXT },
  { router: routines, request: 'GET /', code: 'routines.list_failed', text: READ_FAILED_TEXT },
  { router: routines, request: `PATCH /${UUID}/status`, body: { status: 'paused' }, code: 'routines.update_failed', text: CHANGE_FAILED_TEXT },
  { router: routines, request: `POST /${UUID}/trigger`, code: 'routines.trigger_failed', text: REQUEST_FAILED_TEXT },
  { router: routines, request: `GET /${UUID}/runs/${UUID}`, code: 'routines.run_detail_failed', text: READ_FAILED_TEXT },
  { router: routines, request: `DELETE /${UUID}`, code: 'routines.delete_failed', text: CHANGE_FAILED_TEXT },
  { router: asks, request: 'GET /pending', code: 'credential_ask.list_failed', text: READ_FAILED_TEXT },
  { router: asks, request: 'GET /mine', code: 'credential_ask.list_failed', text: READ_FAILED_TEXT },
  { router: asks, request: `POST /${UUID}/approve`, code: 'credential_ask.approve_failed', text: CHANGE_FAILED_TEXT },
  { router: asks, request: `POST /${UUID}/cancel`, code: 'credential_ask.cancel_failed', text: CHANGE_FAILED_TEXT },
  { router: datasets, request: 'GET /', code: 'dataset.internal_error', text: READ_FAILED_TEXT },
  { router: datasets, request: `DELETE /${UUID}`, code: 'dataset.internal_error', text: CHANGE_FAILED_TEXT },
  { router: profiles, request: 'GET /sample/agent-md', code: 'profile_storage.internal', text: READ_FAILED_TEXT },
  { router: profiles, request: 'DELETE /sample/knowledge/notes.md', code: 'profile_storage.internal', text: CHANGE_FAILED_TEXT },
  { router: profiles, request: 'GET /health', code: 'profile_health.internal', text: READ_FAILED_TEXT },
  { router: profiles, request: 'GET /sample/health', code: 'profile_health.internal', text: READ_FAILED_TEXT },
  { router: () => createProfilesRouter({ registry: { list: throwsNow }, catalog: unused } as never), request: 'GET /export', code: 'profiles.export_failed', text: READ_FAILED_TEXT },
  { router: () => createProfilesRouter({ registry: { get: throwsNow, has: throwsNow }, catalog: unused } as never), request: 'POST /production/apply', code: 'profiles.apply_failed', text: CHANGE_FAILED_TEXT },
  { router: profiles, request: 'GET /sample/snapshots', code: 'profile_snapshot.internal', text: READ_FAILED_TEXT },
  { router: () => createSkillPromotionRouter({ store: failing, transaction: inMemoryTransaction() } as never), request: 'POST /s1/promote', body: { targetScope: { kind: 'org', orgId: 'sample' } }, code: 'skill_promotion.failed', text: CHANGE_FAILED_TEXT },
  { router: () => createAdminTriggersRouter({ triggers: () => ({ service: failing, store: failing, profiles: failing, grants: failing }) }), request: 'GET /', code: 'triggers.failed', text: READ_FAILED_TEXT },
  { router: () => createChatSessionsRouter({ getStore: getFailing } as never), request: 'GET /sessions', code: 'internal_error', text: READ_FAILED_TEXT, extra: { error: 'internal_error' } },
  { router: () => createBuilderRouter({ store: failing, quota: failing }), request: 'GET /drafts', code: 'builder.list_failed', text: READ_FAILED_TEXT },
  { router: () => createBuilderRouter({ store: failing, quota: failing }), request: `POST /drafts/${UUID}/manifest-preview`, code: 'builder.manifest_preview_failed', text: READ_FAILED_TEXT },
  { router: installRouter, request: `POST /drafts/${UUID}/install`, body: { review: { fingerprint: 'a'.repeat(64), installed: { version: null, manifestFingerprint: null } } }, code: 'builder.install_failed', text: CHANGE_FAILED_TEXT },
  { router: installRouter, request: 'POST /drafts/from-installed/sample', code: 'builder.clone_failed', text: CHANGE_FAILED_TEXT },
  { router: () => createMemoryPromoteRouter({ store: failing }), request: 'GET /sample', code: 'audit_read_failed', text: READ_FAILED_TEXT, extra: { error: 'audit_read_failed' } },
  { router: () => createMemoryPurgeRouter({ store: failing } as never), request: 'POST /preview', body: { axis: 'agent', selector: 'sample' }, code: 'memory_purge_preview_failed', text: READ_FAILED_TEXT, extra: { error: 'memory_purge_preview_failed' } },
  { router: () => createAdminDefaultAgentsRouter(live), request: 'GET /', text: READ_FAILED_TEXT, ...internal },
  { router: () => createAdminChannelsRouter(live), request: 'DELETE /binding', body: { channel_type: 'teams', channel_key: 'c1' }, text: CHANGE_FAILED_TEXT, ...internal },
  { router: () => createAdminAgentsRouter(live), request: 'GET /deleted', text: READ_FAILED_TEXT, ...internal },
  { router: () => createAgentBuilderRouter(live), request: `POST /mcp-servers/${UUID}/discover`, code: 'mcp_discover_failed', text: CHANGE_FAILED_TEXT, extra: { error: 'mcp_discover_failed' } },
  { router: () => createAgentBuilderRouter(live), request: 'GET /skills', text: READ_FAILED_TEXT, ...internal },
];

void describe('converted routes answer an unexpected failure without its cause', () => {
  const logged: string[] = [];
  const originalError = console.error;
  before(() => {
    console.error = (...args: unknown[]) => void logged.push(args.map(String).join(' '));
  });
  after(() => {
    console.error = originalError;
  });

  for (const { router, request, body, code, text, extra } of CASES) {
    void it(`${code}: ${request}`, async () => {
      const app = express();
      app.use(express.json());
      app.use((req, _res, next) => {
        signIn(req, { sub: UUID, email: 'robin@example.test', idaria_user_id: UUID, role: 'admin', provider: 'local' });
        next();
      });
      app.use(router());
      const server = app.listen(0, '127.0.0.1');
      await new Promise((resolve) => server.once('listening', resolve));
      logged.length = 0;
      try {
        const [method, path] = request.split(' ') as [string, string];
        const res = await fetch(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}${path}`, {
          method,
          ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
        });
        const answer = await res.text();
        assert.doesNotMatch(answer, /cause-marker/);
        assert.deepEqual([res.status, JSON.parse(answer)], [500, { ...extra, code, message: text }]);
        assert.ok(logged.some((line) => line.includes(`${code}: Error: ${CAUSE}`)), 'the cause is in the log, under the code');
      } finally {
        await new Promise((resolve) => server.close(resolve));
      }
    });
  }
});
