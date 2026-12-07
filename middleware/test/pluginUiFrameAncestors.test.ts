/**
 * #2504 — plugin tabs (`/p/…`) load in every host Teams frames them in:
 * desktop, Teams on the web (`teams.cloud.microsoft`), Outlook and the
 * Microsoft 365 app. The header comes from `withIframeSafeHeaders`.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { Response } from 'express';

import { withIframeSafeHeaders } from '../packages/harness-ui-helpers/src/route.js';

function headersOf(preset: Record<string, string> = {}): Record<string, string> {
  const headers: Record<string, string> = { ...preset };
  const res = {
    getHeader: (name: string) => headers[name.toLowerCase()],
    setHeader: (name: string, value: string) => {
      headers[name.toLowerCase()] = value;
    },
  } as unknown as Response;
  withIframeSafeHeaders(res);
  return headers;
}

function frameAncestors(csp: string | undefined): string[] {
  const directive = (csp ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith('frame-ancestors '));
  return directive ? directive.split(/\s+/).slice(1) : [];
}

describe('plugin UI helpers: frame-ancestors for Teams hosts', () => {
  it('allows Teams desktop, Teams on the web, Outlook and the Microsoft 365 app', () => {
    const ancestors = frameAncestors(headersOf()['content-security-policy']);
    for (const host of [
      "'self'",
      'https://teams.microsoft.com',
      'https://*.teams.microsoft.com',
      'https://*.cloud.microsoft',
      'https://*.office.com',
      'https://outlook.office365.com',
      'https://*.microsoft365.com',
    ]) {
      assert.ok(ancestors.includes(host), `${host} may frame a tab`);
    }
  });

  it('names no wildcard host and no plain-http source', () => {
    const ancestors = frameAncestors(headersOf()['content-security-policy']);
    assert.equal(ancestors.includes('*'), false);
    assert.equal(ancestors.includes('https:'), false);
    assert.equal(ancestors.some((host) => host.startsWith('http://')), false);
  });

  it('keeps a CSP the handler set itself', () => {
    const headers = headersOf({ 'content-security-policy': "frame-ancestors 'none'" });
    assert.equal(headers['content-security-policy'], "frame-ancestors 'none'");
  });
});
