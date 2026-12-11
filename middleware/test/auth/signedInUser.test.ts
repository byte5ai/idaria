// ADR 0449 rule 1 — a kernel route that records who did something has no
// substitute name: without a signed-in person it answers 401 and changes nothing.

import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import express, { type RequestHandler } from 'express';

import { createAudienceGrantRouter } from '../../src/audience/routes.js';
import { IdentityWithdrawnError } from '../../src/auth/requestIdentity.js';
import { assertSignedIn, NotSignedInError, signedInEmail, signedInSub } from '../../src/auth/signedInUser.js';
import { createConductorRouter } from '../../src/conductor/routes.js';
import { createAppServer, createTerminalHandler } from '../../src/http/terminalHandler.js';
import { WORKFORCE_PLAN } from '../../src/platform/modelWorkKinds.js';
import { createModelWorkRuns } from '../../src/platform/modelWorkRuns.js';
import { createMissReportRoutes } from '../../src/privacy/missReportRoutes.js';
import { createFieldClassificationRoutes } from '../../src/privacy/fieldClassification/routes.js';
import { createAgentBuilderRouter } from '../../src/routes/agentBuilder.js';
import { createAdminUpdateRouter } from '../../src/routes/adminUpdate.js';
import { createOperatorDefaultAgentsRouter } from '../../src/routes/managementLayer.js';
import { createModelWorkRouter } from '../../src/routes/modelWork.js';
import { createOperatorAgentsRouter } from '../../src/routes/operatorAgents.js';
import { createOperatorAgentTeamsRouter } from '../../src/routes/operatorAgentTeams.js';
import { createOperatorConsultationRouter } from '../../src/routes/operatorConsultation.js';
import { createOperatorCredentialGrantRouter } from '../../src/routes/operatorCredentialGrants.js';
import { createOperatorExecutionRouter } from '../../src/routes/operatorExecution.js';
import { createOperatorTriggersRouter } from '../../src/routes/operatorTriggers.js';
import { createPackagesRouter } from '../../src/routes/packages.js';
import { createProfilesRouter } from '../../src/routes/profiles.js';
import { commitGrants } from '../../src/routes/runtimeGrants.js';
import { createStoreRouter } from '../../src/routes/store.js';
import { markKernelBuilt } from '../_helpers/kernelBootHandles.js';
import { signedInRequest, signIn, TEST_OPERATOR } from '../_helpers/requestIdentity.js';

const ID = '6d0f7a52-6f0e-4c55-9a1e-2b8f4c1d7e90';

describe('ADR 0449 · the name of the signed-in person', () => {
  it('is the claim of the verified session', () => {
    const req = signedInRequest(TEST_OPERATOR);
    assert.equal(signedInSub(req), TEST_OPERATOR.sub);
    assert.equal(signedInEmail(req), TEST_OPERATOR.email);
  });

  it('is refused without a session or without the claim', () => {
    assert.throws(() => signedInSub(signedInRequest(undefined)), NotSignedInError);
    assert.throws(() => assertSignedIn(signedInRequest(undefined)), NotSignedInError);
    assert.throws(() => signedInEmail(signedInRequest({ sub: 'anna' })), NotSignedInError);
    assert.throws(() => signedInSub(signedInRequest({ sub: '', email: 'anna@example.com' })), NotSignedInError);
  });

  it('is an error once the session was withdrawn', () => {
    const req = signedInRequest(TEST_OPERATOR);
    signIn(req, undefined);
    assert.throws(() => signedInSub(req), IdentityWithdrawnError);
    assert.throws(() => assertSignedIn(req), IdentityWithdrawnError);
  });
});

/** A dependency of a router: a method call on it is recorded and fails. */
function untouched(used: string[]): never {
  const methods = new Proxy({}, {
    get: (_target, key) => () => {
      used.push(String(key));
      throw new Error('not to be called');
    },
  });
  return methods as never;
}

describe('ADR 0449 · routes that record a person', () => {
  const cases: ReadonlyArray<readonly [string, (used: string[]) => RequestHandler, string, string]> = [
    ['answer a human step', (u) => createConductorRouter({ executor: untouched(u) } as never), 'POST', `/awaits/${ID}/respond`],
    ['cancel a run', (u) => createConductorRouter({ executor: untouched(u) } as never), 'POST', `/flow/runs/${ID}/cancel`],
    ['resolve a miss report', (u) => createMissReportRoutes(untouched(u)), 'POST', `/${ID}/resolve`],
    ['cancel an operator job', (u) => createModelWorkRouter({ runs: untouched(u) } as never), 'POST', `/${ID}/cancel`],
    ['clear a kill switch', (u) => createOperatorExecutionRouter({ store: () => untouched(u) } as never), 'DELETE', `/kill-switches/${ID}`],
    ['pause a trigger', (u) => createOperatorTriggersRouter({ triggers: () => ({ service: untouched(u) }) } as never), 'POST', `/${ID}/pause`],
    ['grant a capability', (u) => createAudienceGrantRouter({ store: untouched(u), actor: signedInEmail }), 'POST', '/direct'],
    ['acknowledge an incident', (u) => createConductorRouter({ incidentStore: untouched(u), workflowStore: untouched(u) } as never), 'POST', '/flow/incident/acknowledge'],
    ['publish a workflow', (u) => createConductorRouter({ workflowStore: untouched(u) } as never), 'POST', '/'],
    ['start an operator job', (u) => createModelWorkRuns({ operatorDailyCalls: 1, maintenanceDailyCalls: 1, pool: untouched(u) }).middleware(WORKFORCE_PLAN), 'POST', '/'],
    ['authorize an MCP server', (u) => createAgentBuilderRouter({ getConfigStore: () => untouched(u), getGraphStore: () => untouched(u), mcpOAuth: untouched(u), markKernelBuilt } as never), 'POST', `/mcp-servers/${ID}/authorize`],
    ['decide on a field', (u) => createFieldClassificationRoutes(untouched(u)), 'POST', `/${ID}/decision`],
    ['convert field entries', (u) => createFieldClassificationRoutes(untouched(u)), 'POST', '/legacy/convert'],
    ['confirm several fields', (u) => createFieldClassificationRoutes(untouched(u)), 'POST', '/bulk/confirm'],
    ['accept declared fields', (u) => createFieldClassificationRoutes(untouched(u)), 'POST', '/declared/plugin/accept'],
    ['set a default agent', (u) => createOperatorDefaultAgentsRouter(untouched(u)), 'PUT', '/'],
    ['delete an agent', (u) => createOperatorAgentsRouter(untouched(u)), 'DELETE', '/sales'],
    ['add a team member', (u) => createOperatorAgentTeamsRouter(untouched(u)), 'PUT', '/agents/sales/team/members/support'],
    ['grant a consultation', (u) => createOperatorConsultationRouter(untouched(u)), 'PUT', '/agents/sales/consultation/grants/support'],
    ['grant a credential', (u) => createOperatorCredentialGrantRouter(untouched(u)), 'PUT', `/agents/sales/credential-grants/${ID}`],
    ['upload a package', (u) => createPackagesRouter({ maxBytes: 1, store: untouched(u) } as never), 'POST', '/upload'],
    ['remove a package', (u) => createPackagesRouter({ maxBytes: 1, registry: untouched(u), store: untouched(u) } as never), 'DELETE', '/plugin'],
    ['acknowledge a code scan', (u) => createStoreRouter(untouched(u)), 'POST', '/plugin/verdict/acknowledgement'],
    ['start an update', (u) => createAdminUpdateRouter(untouched(u)), 'POST', '/'],
    ['take a profile snapshot', (u) => createProfilesRouter({ profilesDir: '/nowhere', snapshots: untouched(u) } as never), 'POST', '/sales/snapshot'],
  ];
  for (const [what, build, method, url] of cases) {
    it(`${what}: 401 and no change without a signed-in person`, async () => {
      const used: string[] = [];
      const app = express();
      app.use(express.json());
      app.use(build(used));
      const server = createAppServer(app, createTerminalHandler({ warn: () => undefined, error: () => undefined }));
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
      try {
        const res = await fetch(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}${url}`, {
          method,
          signal: AbortSignal.timeout(5_000),
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ userId: 'anna', capability: 'x', response: {} }),
        });
        assert.equal(res.status, 401);
        assert.deepEqual(used, []);
      } finally {
        await new Promise((done) => server.close(done));
      }
    });
  }

  it('consent to runtime grants is refused without a signed-in person', async () => {
    const used: string[] = [];
    const consent = commitGrants(untouched(used), 'plugin', {} as never, signedInRequest(undefined), untouched(used));
    await assert.rejects(consent, NotSignedInError);
    assert.deepEqual(used, []);
  });

  it('no kernel module puts a name in the place of a missing identity', () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.ts'));
    const substitute =
      /(?:[sS]essionOf\(req\)|sessionIdentity\(req\)|auditActorFromRequest\(req\)|\b(?:actor|session|claims))(?:\??\.(?:sub|email|id|uid))?\s*(?:\?\?|\|\|)\s*['"`][^'"`]*['"`]/g;
    const found = files.flatMap((file) =>
      (readFileSync(path.join(src, file), 'utf8').match(substitute) ?? []).map((text) => `${file.split(path.sep).join('/')}: ${text}`),
    );
    // Log lines that may say nobody is known, and two services that refuse or
    // are never reached without an actor. None of them decides anything.
    assert.deepEqual(found.sort(), [
      "routes/agentBuilder.ts: actor ?? 'unknown'",
      "routes/agentBuilder.ts: sessionIdentity(req) ?? 'unknown'",
      "routes/agentBuilder.ts: sessionIdentity(req) ?? 'unknown'",
      "routes/runtimeGrants.ts: actor.email ?? 'unknown actor'",
      "services/memoryPromote.ts: actor ?? ''",
      "services/memoryPurgeAudit.ts: actor.id ?? 'unknown'",
    ]);
  });
});
