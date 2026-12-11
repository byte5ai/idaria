/**
 * #2735 — a route answers an unexpected failure with its code and a fixed text
 * (`answerInternalError`); the error's own text goes to the server log. This
 * guard searches `src/routes` for a 5xx answer built from a caught error and
 * fails on every place not listed below.
 *
 * Add to the list only where the administrator acts on the text: a typed error
 * idaria words itself, the answer of a provider or connection, the output of
 * the administrator's own draft. Everything else uses `answerInternalError`.
 */

import { strict as assert } from 'node:assert';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { findErrorTextAnswers } from './routeErrorTextScan.js';

const ROUTES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'routes');

interface Exception {
  /** How many such answers the place has. */
  readonly count: number;
  readonly reason: string;
}

const EXCEPTIONS: Readonly<Record<string, Exception>> = {
  'adminEmbeddingProvider.ts handleReactivate': { count: 1, reason: 'why the provider plugin did not start; the administrator fixes its setup' },
  'adminEmbeddingProvider.ts handleSwitch': { count: 1, reason: 'GateReevaluationFailed, a fixed text' },
  'adminProviders.ts POST /oauth/start': { count: 1, reason: "the provider's answer to the sign-in request" },
  'adminProviders.ts POST /oauth/poll': { count: 1, reason: "the provider's answer to the sign-in; storing the tokens is caught separately" },
  'adminRegistries.ts withStore': { count: 1, reason: 'typed registry config error with its own code' },
  'adminSettings.ts PATCH /': { count: 1, reason: 'ConfigChangeRefusedError, worded by idaria (#2728)' },
  'agentBuilder.ts POST /mcp-servers/:id/discover': { count: 3, reason: 'connection check: what the MCP server or the connect guard reported' },
  'agentBuilder.ts POST /mcp-servers/:id/authorize': { count: 2, reason: "typed OAuth discovery error, and a registration endpoint that gave no answer" },
  'agentBuilder.ts GET /mcp-registries/:id/catalog': { count: 1, reason: 'typed registry error with its own code' },
  'agentBuilder.ts POST /mcp-servers/from-registry': { count: 1, reason: 'typed registry error with its own code' },
  'builder.ts sendError': { count: 1, reason: 'below 500 only; a 5xx returns before it' },
  'builderPreview.ts GET /drafts/:id/preview/ui-route/:routeId': { count: 1, reason: "output of the administrator's own draft" },
  'builderPreview.ts proxyCapturedHtmlRoute': { count: 1, reason: "output of the administrator's own draft" },
  'builderPreview.ts sendError': { count: 2, reason: "BuildPipelineError, and the text adminText() releases (the administrator's own draft)" },
  'chat.ts POST /chat': { count: 1, reason: 'already classified and worded by idaria (ADR-0404)' },
  'install.ts handleError': { count: 1, reason: 'InstallError with its own code' },
  'memoryPromote.ts POST /:slug': { count: 1, reason: 'below 500 only; a 5xx returns before it' },
  'memoryPurge.ts DELETE /': { count: 1, reason: 'PluginDataPurgeError, worded by idaria (plugin, step, SQLSTATE)' },
  'adminAgents.ts DELETE /:slug/teams/:teamId': { count: 1, reason: "the connector's answer to the removal" },
  'adminAgents.ts POST /:slug/teams-identity/reset': { count: 1, reason: 'typed TeamsIdentityResetUnsupportedError' },
  'adminTeamsSignIn.ts fail': { count: 1, reason: 'DelegatedSignInUnavailableError with its own code' },
  'profiles.ts handleSnapshotError': { count: 1, reason: 'SnapshotIntegrityError with its own code' },
  'registryInstall.ts POST /:id': { count: 2, reason: 'typed registry and package errors with their own codes' },
  'runtime.ts PATCH /installed/:id/config': { count: 1, reason: 'typed rebuild error naming the plugin that stayed down' },
  'runtime.ts answerConfigChangeRefused': { count: 1, reason: 'ConfigChangeRefusedError, worded by idaria (#2728)' },
  'runtime.ts applySetupValues': { count: 2, reason: 'typed rebuild error, and SetupValuesWriteError with a fixed text (#2734)' },
  'runtime.ts sendOptionsError': { count: 2, reason: "the plugin's options provider" },
};

function routeFiles(): string[] {
  return readdirSync(ROUTES_DIR, { recursive: true, encoding: 'utf8' })
    .filter((name) => name.endsWith('.ts'))
    .sort();
}

void describe('route error text guard', () => {
  const found = new Map<string, string[]>();
  for (const name of routeFiles()) {
    for (const site of findErrorTextAnswers(name, readFileSync(path.join(ROUTES_DIR, name), 'utf8'))) {
      const key = `${name} ${site.where}`;
      found.set(key, [...(found.get(key) ?? []), `${name}:${String(site.line)} ${site.text}`]);
    }
  }

  void it('no route answers a 5xx with the text of an error, outside the listed places', () => {
    const unlisted = [...found].filter(([key, sites]) => sites.length > (EXCEPTIONS[key]?.count ?? 0));
    assert.deepEqual(
      unlisted.flatMap(([key, sites]) => [`in ${key}:`, ...sites]),
      [],
      'use answerInternalError() from src/routes/internalErrorAnswer.ts',
    );
  });

  void it('lists no place that is gone', () => {
    const stale = Object.entries(EXCEPTIONS).filter(([key, { count }]) => (found.get(key)?.length ?? 0) < count);
    assert.deepEqual(stale.map(([key]) => key), []);
  });
});

void describe('findErrorTextAnswers', () => {
  const count = (body: string): number => findErrorTextAnswers('sample.ts', body).length;
  const inCatch = (body: string): string => `router.get('/x', async (req, res) => { try { await run(); } catch (err) { ${body} } });`;

  const FOUND: Readonly<Record<string, string>> = {
    'err.message': inCatch('res.status(500).json({ message: err.message });'),
    'a cast': inCatch('res.status(500).json({ message: (err as Error).message });'),
    'String(err)': inCatch('res.status(503).json({ message: String(err) });'),
    'a helper call': inCatch('res.status(502).json({ message: errorMessage(err) });'),
    'a template string': inCatch('res.status(500).send(`failed: ${err}`);'),
    'a local variable': inCatch('const message = err instanceof Error ? err.message : String(err); res.status(500).json({ message });'),
    'a variable set later': inCatch('let m = ""; m = err.message; res.status(500).json({ m });'),
    'a computed status': inCatch('const status = known(err) ? 404 : 500; res.status(status).json({ message: err.message });'),
    'a field set on the body': inCatch('const body: Record<string, unknown> = {}; body.message = err.message; res.status(500).json(body);'),
    'a status set before': inCatch('res.status(500); res.json({ message: err.message });'),
    'a statusCode set before': inCatch('res.statusCode = 500; res.json({ message: err.message });'),
    'a .catch() handler': "run().catch((failure: unknown) => { res.status(500).json({ message: String(failure) }); });",
    'a status argument': inCatch('sendJson(res, 500, { message: err.message });'),
    'a result object': 'function toHttp(err: unknown) { return { status: 500, message: String(err) }; }',
    'a helper that answers its parameter':
      'function fail(res, text) { res.status(500).json({ message: text }); }' + inCatch('fail(res, err.message);'),
    'an extra field of answerInternalError': inCatch("answerInternalError(res, { code: 'x', text: T, extra: { m: err.message } }, err, 'x');"),
  };
  for (const [name, source] of Object.entries(FOUND)) {
    void it(`finds ${name}`, () => assert.equal(count(source), 1));
  }

  const PASSED: Readonly<Record<string, string>> = {
    'a 4xx answer': inCatch('res.status(400).json({ message: err.message });'),
    'a 4xx status argument': 'function sendJson(res, status, body) { res.status(status).json(body); }' + inCatch('sendJson(res, 422, { message: err.message });'),
    'a 4xx set before': inCatch('res.status(400); res.json({ message: err.message });'),
    'a number that is no status': inCatch('console.error(truncate(err.message, 500)); res.status(500).json({ ok: false });'),
    'a loose comparison': inCatch('res.status(500).json({ failed: err != null });'),
    'a fixed text': inCatch("console.error(err); res.status(500).json({ message: 'failed' });"),
    'a code of the error': inCatch('res.status(500).json({ code: err.code });'),
    'a destructured code': inCatch('const { status, code } = toHttp(err); res.status(status).json({ code });'),
    'answerInternalError': inCatch("answerInternalError(res, { code: 'x', text: T }, err, 'x');"),
  };
  for (const [name, source] of Object.entries(PASSED)) {
    void it(`passes ${name}`, () => assert.equal(count(source), 0));
  }
});
