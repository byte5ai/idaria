import { strict as assert } from 'node:assert';
import { after, before, describe, it } from 'node:test';

import {
  MAX_TLS_TRUST_CERTIFICATES,
  MAX_TLS_TRUST_ENTRIES,
  MAX_TLS_TRUST_PEM_CHARS,
  certificatesOf,
  normalizeTlsTrustHost,
  parseCaBundle,
  readStoredTlsTrust,
} from '../src/platform/pluginTlsTrust.js';
import { createTestCa, skipWithoutOpenssl, type TestCa } from './_helpers/tlsFixtures.js';

/**
 * ADR-0395 — what a TLS trust entry may be: one exact host, certificates only.
 */

describe('normalizeTlsTrustHost', () => {
  it('accepts one exact host name or IP address, lower-cased', () => {
    assert.equal(normalizeTlsTrustHost(' ERP.Internal.Example '), 'erp.internal.example');
    assert.equal(normalizeTlsTrustHost('odoo'), 'odoo');
    assert.equal(normalizeTlsTrustHost('10.0.0.5'), '10.0.0.5');
    assert.equal(normalizeTlsTrustHost('[FD00::1]'), 'fd00::1');
    // An IPv6 address in the spelling a request URL's host has.
    assert.equal(normalizeTlsTrustHost('FD00:0:0::0001'), 'fd00::1');
    assert.equal(normalizeTlsTrustHost('odoo_web'), 'odoo_web');
  });

  it('refuses anything that is not one host', () => {
    for (const value of [
      '',
      '*.example.com',
      '*',
      'https://erp.example.com',
      'erp.example.com:8443',
      'erp.example.com/path',
      'erp..example.com',
      '-erp.example.com',
      'erp example.com',
      'a'.repeat(254),
      'fe80::1%eth0',
      42,
      null,
      undefined,
    ]) {
      assert.equal(normalizeTlsTrustHost(value), undefined, JSON.stringify(value));
    }
  });
});

describe('parseCaBundle', { skip: skipWithoutOpenssl() }, () => {
  let ca: TestCa;
  let other: TestCa;
  before(() => {
    ca = createTestCa();
    other = createTestCa('idaria test second CA');
  });
  after(() => {
    ca.dispose();
    other.dispose();
  });

  it('reduces a certificate to its PEM and says what it is', () => {
    const result = parseCaBundle(`Bag Attributes\n  friendlyName: x\n${ca.caPem}\n`);
    assert.ok(result.ok);
    assert.equal(result.certificates.length, 1);
    const info = result.certificates[0]!;
    assert.equal(info.subject, 'CN=idaria test private CA');
    assert.equal(info.self_signed, true);
    assert.match(info.fingerprint_sha256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    assert.ok(Date.parse(info.not_after) > Date.now());
    // Only the certificate is kept; the attribute lines are gone.
    assert.ok(result.pem.startsWith('-----BEGIN CERTIFICATE-----'));
    assert.equal(result.pem.includes('Bag Attributes'), false);
    assert.deepEqual(certificatesOf(result.pem), result.certificates);
  });

  it('keeps several certificates and drops a repeated one', () => {
    const result = parseCaBundle(ca.caPem + other.caPem + ca.caPem);
    assert.ok(result.ok);
    assert.equal(result.certificates.length, 2);
  });

  it('refuses a private key and does not repeat it', () => {
    const result = parseCaBundle(ca.caPem + ca.someKeyPem);
    assert.equal(result.ok, false);
    assert.ok(!result.ok);
    assert.equal(result.code, 'not_a_certificate');
    const keyBody = ca.someKeyPem.split('\n')[1]!;
    assert.equal(result.message.includes(keyBody), false);
  });

  it('refuses a block that is opened and not closed, and never repeats a block label', () => {
    const cut = ca.someKeyPem.slice(0, ca.someKeyPem.indexOf('-----END'));
    const unterminated = parseCaBundle(ca.caPem + cut);
    assert.ok(!unterminated.ok);
    assert.equal(unterminated.code, 'invalid_pem');

    const label = 'X'.repeat(40);
    const foreign = parseCaBundle(`${ca.caPem}-----BEGIN ${label}-----\nAAAA\n-----END ${label}-----\n`);
    assert.ok(!foreign.ok);
    assert.equal(foreign.code, 'not_a_certificate');
    assert.equal(foreign.message.includes(label), false);

    const longLabel = parseCaBundle(`-----BEGIN ${'X'.repeat(200)}-----\nAAAA\n-----END ${'X'.repeat(200)}-----\n`);
    assert.ok(!longLabel.ok);
    assert.equal(longLabel.code, 'invalid_pem');
  });

  it('reads a hostile value in linear time', () => {
    const hostile = '-----BEGIN A-----\n'.repeat(1_800).slice(0, 32_000);
    const started = performance.now();
    const result = parseCaBundle(hostile);
    assert.ok(!result.ok);
    assert.ok(performance.now() - started < 50, 'an unterminated block must end the scan at once');
  });

  it('refuses a value that is not PEM, is empty or is too long', () => {
    for (const value of ['', '   ', 'not a certificate', 42, null]) {
      const result = parseCaBundle(value);
      assert.ok(!result.ok);
      assert.equal(result.code, 'invalid_pem');
    }
    const long = parseCaBundle(ca.caPem + ' '.repeat(MAX_TLS_TRUST_PEM_CHARS));
    assert.ok(!long.ok);
    assert.equal(long.code, 'invalid_pem');
  });

  it('refuses a certificate block that cannot be read', () => {
    const result = parseCaBundle('-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n');
    assert.ok(!result.ok);
    assert.equal(result.code, 'invalid_pem');
  });

  it('refuses more certificates than a host may carry', () => {
    const many = Array.from({ length: MAX_TLS_TRUST_CERTIFICATES + 1 }, () => ca.caPem).join('');
    const result = parseCaBundle(many);
    assert.ok(!result.ok);
    assert.equal(result.code, 'too_many_certificates');
  });

  it('refuses a certificate that has expired', () => {
    const later = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    const result = parseCaBundle(ca.caPem, later);
    assert.ok(!result.ok);
    assert.equal(result.code, 'expired');
  });

  it('reads stored entries and drops what is not a well-formed entry', () => {
    const pem = (parseCaBundle(ca.caPem) as { pem: string }).pem;
    const stored = readStoredTlsTrust({
      http_tls_trust: [
        { host: 'erp.internal.example', ca_pem: pem, granted_by: 'op@example.com', granted_at: '2026-12-07T00:00:00.000Z' },
        { host: 'erp.internal.example', ca_pem: pem },
        { host: '*.internal.example', ca_pem: pem },
        { host: 'other.internal.example', ca_pem: 'nothing' },
        { host: 'third.internal.example' },
        'text',
        null,
      ],
    });
    assert.deepEqual(stored, [
      {
        host: 'erp.internal.example',
        ca_pem: pem,
        granted_by: 'op@example.com',
        granted_at: '2026-12-07T00:00:00.000Z',
      },
    ]);
    assert.deepEqual(readStoredTlsTrust(undefined), []);
    assert.deepEqual(readStoredTlsTrust({ http_tls_trust: 'x' }), []);
    const tooMany = Array.from({ length: MAX_TLS_TRUST_ENTRIES + 3 }, (_, i) => ({
      host: `h${String(i)}.internal.example`,
      ca_pem: pem,
    }));
    assert.equal(readStoredTlsTrust({ http_tls_trust: tooMany }).length, MAX_TLS_TRUST_ENTRIES);
  });
});
