/**
 * S3c (spec 2042 §5.10) — the Plugin Builder's boilerplates hand a tool's
 * declared PII fields to the kernel with its registration
 * (`ctx.tools.register(spec, handler, { piiFields })`), so the Privacy Shield
 * masks them in every result. Before, `registerTools.ts` had no slot for them.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import { z } from 'zod';

import { registerToolkit as registerIntegrationToolkit } from '../../assets/boilerplate/integration/registerTools.js';
import { registerToolkit as registerToolToolkit } from '../../assets/boilerplate/tool/registerTools.js';

const PII = [{ path: '[].name', idPath: '[].id', type: 'PERSON' as const }];

function fakeCtx() {
  const registered: { name: string; options: unknown }[] = [];
  const ctx = {
    tools: {
      register(spec: { name: string }, _handler: unknown, options?: unknown) {
        registered.push({ name: spec.name, options });
        return () => undefined;
      },
    },
  };
  return { ctx, registered };
}

function toolkit() {
  const input = z.object({ query: z.string() });
  return {
    tools: [
      { id: 'list_people', description: 'people', input, piiFields: PII, run: async () => [] },
      { id: 'count_rows', description: 'rows', input, run: async () => 0 },
    ],
    close: async () => undefined,
  };
}

describe('Builder boilerplate registerTools — piiFields', () => {
  for (const [kind, register] of [
    ['tool', registerToolToolkit],
    ['integration', registerIntegrationToolkit],
  ] as const) {
    it(`${kind}: a tool's piiFields go with its registration, a tool without them registers without options`, () => {
      const { ctx, registered } = fakeCtx();
      register(ctx as never, toolkit() as never);
      assert.deepEqual(registered, [
        { name: 'list_people', options: { piiFields: PII } },
        { name: 'count_rows', options: undefined },
      ]);
    });
  }
});

describe('Builder boilerplate registerTools — access scopes (ADR 0424)', () => {
  for (const [kind, register] of [
    ['tool', registerToolToolkit],
    ['integration', registerIntegrationToolkit],
  ] as const) {
    it(`${kind}: a tool with an access scope registers with it where the host enforces scopes`, () => {
      const { ctx, registered } = fakeCtx();
      const withScopes = { ...ctx, accessScopes: {}, log: () => undefined };
      register(withScopes as never, toolkit() as never, { list_people: 'people.list' });
      assert.deepEqual(registered, [
        { name: 'list_people', options: { piiFields: PII, accessScope: 'people.list' } },
        { name: 'count_rows', options: undefined },
      ]);
    });

    it(`${kind}: a tool with an access scope is not registered on a host without ctx.accessScopes`, () => {
      const { ctx, registered } = fakeCtx();
      const logs: string[] = [];
      register({ ...ctx, log: (line: string) => void logs.push(line) } as never, toolkit() as never, { list_people: 'people.list' });
      assert.deepEqual(registered, [{ name: 'count_rows', options: undefined }]);
      assert.ok(logs.some((l) => l.includes('list_people') && l.includes('not registered')));
    });
  }
});

describe('Builder boilerplate registerTools — a scope for an unknown tool (ADR 0424)', () => {
  for (const [kind, register] of [
    ['tool', registerToolToolkit],
    ['integration', registerIntegrationToolkit],
  ] as const) {
    it(`${kind}: refuses the activation instead of running a tool unscoped`, () => {
      const { ctx, registered } = fakeCtx();
      assert.throws(
        () => register({ ...ctx, accessScopes: {}, log: () => undefined } as never, toolkit() as never, { list_persons: 'people.list' }),
        /list_persons/,
      );
      assert.deepEqual(registered, []);
    });
  }
});
