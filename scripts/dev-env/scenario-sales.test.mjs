// Run: node --test scripts/dev-env/scenario-sales.test.mjs
// Runs `scenario.mjs --sales` against an in-process mock kernel (nothing under
// ~/.idaria-dev, no idaria-dev instance, no Odoo) and checks the guard, the
// plugin preflight and what the build writes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const SCENARIO = new URL('./scenario.mjs', import.meta.url).pathname;
const SECRET = 'crm-secret-key-0123456789';
const MAIN_URL = 'https://odoo.example.com';
const CRM_URL = 'http://host.docker.internal:8069';

function mockKernel({ connectorVersion = '0.9.0', crmInstalled = true, catalogCrm = true, staleGrant = false, crmStatus = 'active' } = {}) {
  const requests = [];
  const installed = [
    { id: '@idaria/integration-odoo', installed_version: connectorVersion },
    ...(crmInstalled ? [{ id: '@idaria/agent-odoo-crm', installed_version: '0.1.0', status: crmStatus, last_activation_error: crmStatus === 'active' ? null : 'toolkit not published' }] : []),
    { id: '@idaria/plugin-privacy-shield', installed_version: '1.0.0' },
  ];
  const catalog = [
    ...(catalogCrm ? [{ id: '@idaria/agent-odoo-crm', capability: 'x' }] : []),
    { id: '@idaria/plugin-privacy-shield', capability: 'y' },
  ];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const path = req.url;
      const raw = Buffer.concat(chunks);
      const body = req.headers['content-type']?.includes('json') && raw.length ? JSON.parse(raw.toString()) : undefined;
      requests.push({ method: req.method, path, body });
      const json = (status, value) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(value));
      };
      if (path === '/api/v1/auth/login/local') {
        res.writeHead(200, { 'set-cookie': 'idaria_session=t; Path=/', 'content-type': 'application/json' });
        return res.end('{}');
      }
      if (path === '/api/v1/admin/runtime/installed') return json(200, { items: installed });
      if (path === '/api/v1/operator/agents/plugin-catalog') return json(200, { items: catalog });
      if (path === '/api/v1/operator/agents' && req.method === 'GET') return json(200, { items: [] });
      if (path === '/api/v1/operator/agents' && req.method === 'POST') return json(201, {});
      if (path.endsWith('/identity') && req.method === 'GET') return json(200, { identity: { revision: 1, avatar: 'x' } });
      if (path.endsWith('/consultation') && req.method === 'GET') {
        const stale = staleGrant && path.includes('/vertrieb/') ? [{ from: 'vertrieb', to: 'chancenbert' }] : [];
        return json(200, { consultable: false, mayConsult: false, consults: stale });
      }
      if (path.endsWith('/team') && req.method === 'GET') return json(200, { members: [] });
      return json(200, {});
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, requests, port: server.address().port })));
}

async function run(args, { kernel, crmUrl = CRM_URL, mainUrl = MAIN_URL, withFile = true } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'idaria-sales-test-'));
  if (withFile) {
    writeFileSync(join(home, 'odoo-crm-test.env'), `IDARIA_DEV_ODOO_CRM_URL=${crmUrl}\nIDARIA_DEV_ODOO_CRM_DB=idaria_crm_test\nIDARIA_DEV_ODOO_CRM_LOGIN=idaria-crm\nIDARIA_DEV_ODOO_CRM_API_KEY=${SECRET}\n`);
  }
  const env = {
    PATH: process.env.PATH,
    IDARIA_DEV_HOME: home,
    IDARIA_DEV_KERNEL_URL: `http://127.0.0.1:${kernel.port}`,
    IDARIA_DEV_ADMIN_EMAIL: 'admin@idaria-dev.local',
    IDARIA_DEV_ADMIN_PASSWORD: 'pw',
    IDARIA_DEV_ODOO_URL: mainUrl,
    IDARIA_DEV_SCENARIO_LEAD_PEOPLE: 'tester@example.com',
    IDARIA_DEV_CRM_ACTIVE_WAIT_MS: '200',
  };
  const child = spawn(process.execPath, [SCENARIO, ...args], { env });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const code = await new Promise((resolve) => child.on('close', resolve));
  return { code, out };
}

const writes = (requests) => requests.filter((r) => r.method !== 'GET' && r.path !== '/api/v1/auth/login/local');

test('builds both agents, the team edge and only the CRM fields', async () => {
  const kernel = await mockKernel();
  const { code, out } = await run(['--sales'], { kernel });
  kernel.server.close();
  assert.equal(code, 0, out);
  const put = (path) => kernel.requests.find((r) => r.method === 'PUT' && r.path === path);
  assert.ok(put('/api/v1/operator/agents/vertrieb/team/members/chancenbert'), 'team edge');
  assert.deepEqual(put('/api/v1/operator/agents/chancenbert/plugins').body.plugins.map((p) => p.id), ['@idaria/agent-odoo-crm', '@idaria/plugin-privacy-shield']);
  assert.equal(put('/api/v1/operator/agents/chancenbert/plugins').body.confirmBroadReach, true);
  assert.deepEqual(put('/api/v1/operator/agents/vertrieb/plugins').body.plugins, []);
  for (const slug of ['vertrieb', 'chancenbert']) {
    const availability = put(`/api/v1/operator/agents/${slug}/availability`).body;
    assert.deepEqual(availability.principals, ['user:admin@idaria-dev.local', 'user:tester@example.com']);
    assert.deepEqual(availability.channels, ['teams', 'web']);
  }
  const config = kernel.requests.find((r) => r.method === 'PATCH' && r.path.endsWith('/config')).body;
  assert.deepEqual(Object.keys(config).sort(), ['odoo_crm_db', 'odoo_crm_login', 'odoo_crm_url', 'odoo_crm_write_hosts', 'odoo_crm_writes_enabled']);
  assert.equal(config.odoo_crm_write_hosts, 'host.docker.internal');
  assert.equal(config.odoo_crm_writes_enabled, true);
  const secrets = kernel.requests.find((r) => r.method === 'PATCH' && r.path.endsWith('/secrets')).body;
  assert.deepEqual(Object.keys(secrets.set), ['odoo_crm_api_key']);
  assert.ok(!out.includes(SECRET), 'the API key is never printed');
  assert.match(out, /\[api\] 01 PATCH/);
});

test('--crm-read-only leaves writes off', async () => {
  const kernel = await mockKernel();
  const { code } = await run(['--sales', '--crm-read-only'], { kernel });
  kernel.server.close();
  assert.equal(code, 0);
  assert.equal(kernel.requests.find((r) => r.method === 'PATCH' && r.path.endsWith('/config')).body.odoo_crm_writes_enabled, false);
});

test('host guard: CRM host equal to the main host aborts without a single write', async () => {
  const kernel = await mockKernel();
  const { code, out } = await run(['--sales'], { kernel, crmUrl: 'http://localhost:8069', mainUrl: 'http://localhost:8070' });
  kernel.server.close();
  assert.equal(code, 1);
  assert.match(out, /host guard/);
  assert.deepEqual(writes(kernel.requests), []);
});

test('host guard: a non-local CRM host aborts without a single write', async () => {
  const kernel = await mockKernel();
  const { code, out } = await run(['--sales'], { kernel, crmUrl: 'https://odoo.byte5.net' });
  kernel.server.close();
  assert.equal(code, 1);
  assert.match(out, /not local/);
  assert.ok(!out.includes(SECRET));
  assert.deepEqual(writes(kernel.requests), []);
});

test('missing CRM settings abort and name the variables', async () => {
  const kernel = await mockKernel();
  const { code, out } = await run(['--sales'], { kernel, withFile: false });
  kernel.server.close();
  assert.equal(code, 1);
  assert.match(out, /IDARIA_DEV_ODOO_CRM_URL/);
  assert.deepEqual(writes(kernel.requests), []);
});

test('connector older than 0.9.0 aborts without building anything', async () => {
  const kernel = await mockKernel({ connectorVersion: '0.8.0' });
  const { code, out } = await run(['--sales'], { kernel });
  kernel.server.close();
  assert.equal(code, 1);
  assert.match(out, /0\.9\.0 or newer/);
  assert.deepEqual(writes(kernel.requests), []);
});

test('agent-odoo-crm not installed aborts without building anything', async () => {
  const kernel = await mockKernel({ crmInstalled: false });
  const { code, out } = await run(['--sales'], { kernel });
  kernel.server.close();
  assert.equal(code, 1);
  assert.match(out, /agent-odoo-crm is not installed/);
  assert.deepEqual(writes(kernel.requests), []);
});

test('installed but not grantable aborts before any write', async () => {
  const kernel = await mockKernel({ catalogCrm: false });
  const { code, out } = await run(['--sales'], { kernel });
  kernel.server.close();
  assert.equal(code, 1);
  assert.match(out, /not grantable/);
  assert.deepEqual(writes(kernel.requests), []);
});

test('--check reports and writes nothing', async () => {
  const kernel = await mockKernel();
  const { code, out } = await run(['--sales', '--check'], { kernel });
  kernel.server.close();
  assert.equal(code, 0, out);
  assert.match(out, /preflight ok/);
  assert.deepEqual(writes(kernel.requests), []);
});

test('the management scenario does not take the sales switches', async () => {
  const kernel = await mockKernel();
  const { code, out } = await run(['--check'], { kernel });
  kernel.server.close();
  assert.equal(code, 1);
  assert.match(out, /belong to --sales/);
});

const GRANT_PATH = '/api/v1/operator/agents/vertrieb/consultation/grants/chancenbert';

test('writes the call limit grant vertrieb → chancenbert after the cleanup (ADR 0421 rule 4)', async () => {
  const kernel = await mockKernel({ staleGrant: true });
  const { code, out } = await run(['--sales'], { kernel });
  kernel.server.close();
  assert.equal(code, 0, out);
  const onGrant = kernel.requests.filter((r) => r.path === GRANT_PATH);
  assert.deepEqual(onGrant.map((r) => r.method), ['PUT'], 'the declared grant is rewritten in place, not deleted first');
  assert.deepEqual(onGrant[0].body, { maxCallsPerTurn: 1 });
  assert.match(out, /\[api\] \d+ PUT \/api\/v1\/operator\/agents\/vertrieb\/consultation\/grants\/chancenbert/);
});

test('the management scenario writes no consultation grant', async () => {
  const kernel = await mockKernel({ staleGrant: true });
  const { code, out } = await run([], { kernel });
  kernel.server.close();
  assert.equal(code, 0, out);
  assert.deepEqual(kernel.requests.filter((r) => r.path.includes('/consultation/grants/') && r.method === 'PUT'), []);
});

test('agent-odoo-crm still errored after the CRM config write aborts before any agent', async () => {
  const kernel = await mockKernel({ crmStatus: 'errored' });
  const { code, out } = await run(['--sales'], { kernel });
  kernel.server.close();
  assert.equal(code, 1, out);
  assert.match(out, /agent-odoo-crm is errored after the CRM connection was written: toolkit not published/);
  assert.ok(!kernel.requests.some((r) => r.method === 'POST' && r.path === '/api/v1/operator/agents'), 'no agent created');
});

test('--check reports the agent plugin status', async () => {
  const kernel = await mockKernel({ crmStatus: 'errored' });
  const { code, out } = await run(['--sales', '--check'], { kernel });
  kernel.server.close();
  assert.equal(code, 0, out);
  assert.match(out, /status errored \(expected before the CRM connection is written/);
});
