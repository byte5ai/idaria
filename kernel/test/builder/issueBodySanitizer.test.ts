import { describe, it } from 'node:test';
import { strict as assert } from 'node:assert';

import {
  hasSensitiveContent,
  sanitizeIssueTitle,
  sanitizeIssueBody,
} from '../../src/plugins/builder/issueBodySanitizer.js';

describe('issueBodySanitizer — secrets scanner', () => {
  it('redacts AWS access keys', () => {
    const result = sanitizeIssueBody(
      'config: AKIAIOSFODNN7EXAMPLE was used during the run',
    );
    assert.match(result.body, /\[REDACTED:aws-access-key\]/);
    assert.equal(result.redactions.length, 1);
    assert.equal(result.redactions[0]?.kind, 'aws-access-key');
  });

  it('redacts classic and fine-grained GitHub PATs', () => {
    const classic = sanitizeIssueBody(
      'PAT: ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    );
    assert.match(classic.body, /\[REDACTED:github-pat\]/);
    assert.ok(classic.redactions.some((r) => r.kind === 'github-pat'));

    const fine = sanitizeIssueBody(
      'token=github_pat_11ABCDEFGHIJKLMNOPQRSTUV_0123456789abcdefghijklmnopqrstuvwxyz0123456789',
    );
    assert.match(fine.body, /\[REDACTED:github-pat\]/);
  });

  it('redacts Slack tokens', () => {
    // Token-shaped string only; intentionally not a real Slack token so the
    // GitHub push-protection scanner does not flag the fixture.
    const slackTokenFixture =
      'xoxb-' + 'NOT-' + 'A-REAL-TOKEN-' + 'FIXTURE-ONLY';
    const result = sanitizeIssueBody(
      `webhook used ${slackTokenFixture} in payload`,
    );
    assert.match(result.body, /\[REDACTED:slack-token\]/);
  });

  it('redacts bearer tokens in Authorization headers', () => {
    const result = sanitizeIssueBody(
      'curl -H "Authorization: Bearer abc123.def456.ghi789" https://api.example.com',
    );
    assert.match(result.body, /\[REDACTED:bearer-token\]/);
  });

  it('redacts email addresses', () => {
    const result = sanitizeIssueBody('Admin notes: contact alice@byte5.de');
    assert.match(result.body, /\[REDACTED:email\]/);
  });

  it('redacts IBANs', () => {
    const result = sanitizeIssueBody(
      'transfer to DE89 3704 0044 0532 0130 00 fails',
    );
    assert.match(result.body, /\[REDACTED:iban\]/);
  });
});

describe('issueBodySanitizer — URL redaction', () => {
  it('redacts internal hosts (.internal, .local)', () => {
    const r1 = sanitizeIssueBody(
      'request to http://api.staging.internal/orders failed',
    );
    assert.match(r1.body, /\[REDACTED:internal-url\]/);

    const r2 = sanitizeIssueBody('open https://printer.local for status');
    assert.match(r2.body, /\[REDACTED:internal-url\]/);
  });

  it('redacts RFC1918 IPs in URLs', () => {
    for (const url of [
      'http://10.0.0.1/admin',
      'http://172.16.0.5:8080/health',
      'http://192.168.1.100/api',
    ]) {
      const r = sanitizeIssueBody(`call ${url} to repro`);
      assert.match(r.body, /\[REDACTED:internal-url\]/, `failed on ${url}`);
    }
  });

  it('redacts localhost URLs', () => {
    const r = sanitizeIssueBody('curl http://localhost:3000/api/v1/test');
    assert.match(r.body, /\[REDACTED:internal-url\]/);
  });

  it('leaves public URLs intact', () => {
    const r = sanitizeIssueBody(
      'see https://github.com/byte5ai/idaria/issues for context',
    );
    assert.equal(r.redactions.length, 0);
    assert.equal(
      r.body,
      'see https://github.com/byte5ai/idaria/issues for context',
    );
  });
});

describe('issueBodySanitizer — internal hosts (#3364)', () => {
  it('redacts the internal URLs of the issue and keeps the public one', () => {
    const raw = [
      'Failed to fetch http://fleet.example.intern:8443/api/vehicles',
      '401 from http://fleet-api:8080/health',
      'Failed to fetch http://10.20.0.17/api',
      'See https://api.example.com/health',
    ].join('\n');
    assert.equal(
      sanitizeIssueBody(raw).body,
      [
        'Failed to fetch [REDACTED:internal-url]',
        '401 from [REDACTED:internal-url]',
        'Failed to fetch [REDACTED:internal-url]',
        'See https://api.example.com/health',
      ].join('\n'),
    );
  });

  it('redacts single-label, internal-suffix, IPv6 and userinfo hosts with ports, any scheme', () => {
    for (const url of [
      'http://fleet-api/health',
      'https://db:5432',
      'postgres://app:pw@fleet-db:5432/fleet',
      'http://admin@fleet.example.intern:8443/x?y=1',
      'http://user:pass@10.1.2.3:8080/',
      'http://svc.default.svc.cluster.local:80/metrics',
      'http://nas.home/share',
      'http://printer.lan.',
      'http://100.64.1.2/',
      'http://[::1]:3000/api',
      'http://[fe80::1%25eth0]/',
      'http://[2001:db8::1]:8443/api',
      'ws://LOCALHOST:9000/socket',
    ]) {
      const r = sanitizeIssueBody(`call ${url} now`);
      assert.equal(r.body, 'call [REDACTED:internal-url] now', url);
    }
  });

  it('keeps public hosts and file paths readable; a public URL loses only its userinfo', () => {
    for (const text of [
      'see https://api.example.com:8443/v1/orders?id=2 now',
      'see http://8.8.8.8/dns now',
      'see https://github.com/byte5ai/idaria/issues/3364. now',
      'at kernel/src/plugins/builder/issueBodySanitizer.ts:127:5 and ./.env.local',
      'file:///etc/idaria/config.yaml',
    ]) {
      assert.equal(sanitizeIssueBody(text).body, text);
    }
    const r = sanitizeIssueBody('GET https://bot:s3cr3t@api.example.com:8443/v1 failed');
    assert.equal(r.body, 'GET https://[REDACTED:secret-value]@api.example.com:8443/v1 failed');
    assert.equal(sanitizeIssueBody(r.body).body, r.body, 'a second pass changes nothing');
  });
});

describe('issueBodySanitizer — truncation', () => {
  it('truncates bodies larger than the maxBytes budget and appends a marker', () => {
    const big = 'a'.repeat(64 * 1024 + 500);
    const result = sanitizeIssueBody(big);
    assert.equal(result.truncated, true);
    assert.ok(result.truncatedBytes >= 500);
    assert.match(result.body, /\[…\] \d+ bytes truncated/);
  });

  it('respects a custom maxBytes setting', () => {
    const result = sanitizeIssueBody('a'.repeat(200), { maxBytes: 100 });
    assert.equal(result.truncated, true);
    assert.match(result.body, /truncated/);
  });

  it('does NOT truncate bodies within the budget', () => {
    const result = sanitizeIssueBody('a'.repeat(100), { maxBytes: 1024 });
    assert.equal(result.truncated, false);
    assert.equal(result.truncatedBytes, 0);
  });
});

describe('issueBodySanitizer — combined patterns', () => {
  it('applies multiple redactions in one body', () => {
    const result = sanitizeIssueBody(
      'AWS=AKIAIOSFODNN7EXAMPLE plus PAT=ghp_abcdefghijklmnopqrstuvwxyz0123456789 plus email alice@byte5.de plus http://10.0.0.1/x',
    );
    assert.equal(result.redactions.length, 4);
    const kinds = new Set(result.redactions.map((r) => r.kind));
    assert.ok(kinds.has('aws-access-key'));
    assert.ok(kinds.has('github-pat'));
    assert.ok(kinds.has('email'));
    assert.ok(kinds.has('internal-url'));
  });

  it('hasSensitiveContent flips true when anything was redacted or truncated', () => {
    const clean = sanitizeIssueBody('totally fine plain text');
    assert.equal(hasSensitiveContent(clean), false);

    const redacted = sanitizeIssueBody('hi alice@example.com');
    assert.equal(hasSensitiveContent(redacted), true);

    const truncated = sanitizeIssueBody('a'.repeat(70_000));
    assert.equal(hasSensitiveContent(truncated), true);
  });

  it('#1783: redacts provider keys, JWTs, key=value secrets, home paths and metadata IPs', () => {
    const raw = [
      'anthropic sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA',
      'openai sk-proj-abcdefghijklmnopqrstuvwxyz12',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      'cfg api_key=geheim123 password: "hunter22"',
      'path /Users/marcel/project/x.ts and /home/bob/.ssh/id_rsa',
      'meta http://169.254.169.254/latest/meta-data and 169.254.169.254',
    ].join('\n');
    const result = sanitizeIssueBody(raw);
    for (const leaked of [
      'sk-ant-api03',
      'sk-proj-',
      'eyJhbGci',
      'geheim123',
      'hunter22',
      '/Users/marcel',
      '/home/bob',
      '169.254.169.254',
    ]) {
      assert.ok(!result.body.includes(leaked), `leaked: ${leaked}`);
    }
    // The setting's name stays readable.
    assert.match(result.body, /api_key=\[REDACTED:secret-value\]/);
    const kinds = new Set(result.redactions.map((r) => r.kind));
    for (const k of ['anthropic-key', 'openai-key', 'jwt', 'secret-value', 'home-path', 'internal-url']) {
      assert.ok(kinds.has(k as never), `missing redaction kind ${k}`);
    }
  });

  it('#1783: an already redacted value is not redacted twice', () => {
    const result = sanitizeIssueBody('api_key=sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA');
    assert.equal(result.body, 'api_key=[REDACTED:anthropic-key]');
  });

  it('#1783: sanitizeIssueTitle redacts, flattens and caps the title', () => {
    const { title, redactions } = sanitizeIssueTitle(`Crash with sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA\nsecond line ${'x'.repeat(400)}`);
    assert.ok(!title.includes('sk-ant'));
    assert.ok(!title.includes('\n'));
    assert.ok(title.length <= 256);
    assert.equal(redactions[0]?.kind, 'anthropic-key');
  });
});
