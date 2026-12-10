// Run: node --test scripts/dev-env/odoo-crm-guard.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkCrmHost, hostOf, isLocalHost, parseCrmEnv, versionAtLeast, missingCrmSettings } from './odoo-crm-guard.mjs';

const MAIN = 'https://odoo.example.com';

test('local hosts pass', () => {
  for (const url of ['http://localhost:8069', 'http://127.0.0.1:8069', 'http://127.1.2.3', 'http://host.docker.internal:8069', 'http://odoo:8069', 'http://[::1]:8069', 'http://LOCALHOST.:8069']) {
    const result = checkCrmHost({ crmUrl: url, mainUrl: MAIN });
    assert.equal(result.ok, true, url);
  }
  assert.equal(checkCrmHost({ crmUrl: 'http://host.docker.internal:8069', mainUrl: MAIN }).host, 'host.docker.internal');
});

test('the host of the main connection is refused, even when local', () => {
  assert.equal(checkCrmHost({ crmUrl: 'https://odoo.example.com/odoo', mainUrl: MAIN }).ok, false);
  assert.equal(checkCrmHost({ crmUrl: 'https://ODOO.example.com.', mainUrl: MAIN }).ok, false);
  assert.equal(checkCrmHost({ crmUrl: 'http://localhost:8069', mainUrl: 'http://localhost:8070' }).ok, false);
});

test('non-local hosts are refused', () => {
  for (const url of ['https://odoo.byte5.net', 'http://10.0.0.5:8069', 'http://localhost.evil.com', 'http://localhost@evil.com', 'http://192.168.1.2', 'ftp://localhost', 'localhost:8069', '', undefined]) {
    assert.equal(checkCrmHost({ crmUrl: url, mainUrl: MAIN }).ok, false, String(url));
  }
});

test('an unreadable main URL fails closed; an unset one is allowed', () => {
  assert.equal(checkCrmHost({ crmUrl: 'http://localhost:8069', mainUrl: 'not a url' }).ok, false);
  assert.equal(checkCrmHost({ crmUrl: 'http://localhost:8069', mainUrl: '' }).ok, true);
});

test('hostOf and isLocalHost', () => {
  assert.equal(hostOf('http://User:pw@Odoo:8069/x'), 'odoo');
  assert.equal(hostOf('nonsense'), null);
  assert.equal(isLocalHost('odoo.internal'), false);
});

test('parseCrmEnv keeps only CRM keys and strips quotes', () => {
  const values = parseCrmEnv('# c\nIDARIA_DEV_ODOO_CRM_URL="http://localhost:8069"\nOTHER=1\nIDARIA_DEV_ODOO_CRM_DB=db\n');
  assert.deepEqual(values, { IDARIA_DEV_ODOO_CRM_URL: 'http://localhost:8069', IDARIA_DEV_ODOO_CRM_DB: 'db' });
});

test('missingCrmSettings names the empty ones', () => {
  assert.deepEqual(missingCrmSettings({ url: 'u', db: '', login: 'l', apiKey: '' }), ['IDARIA_DEV_ODOO_CRM_DB', 'IDARIA_DEV_ODOO_CRM_API_KEY']);
});

test('versionAtLeast', () => {
  assert.equal(versionAtLeast('0.9.0', '0.9.0'), true);
  assert.equal(versionAtLeast('0.10.1', '0.9.0'), true);
  assert.equal(versionAtLeast('0.8.0', '0.9.0'), false);
  assert.equal(versionAtLeast('1.0.0-rc.1', '0.9.0'), true);
  assert.equal(versionAtLeast(undefined, '0.9.0'), false);
});
